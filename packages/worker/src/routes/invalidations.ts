import { zValidator } from "../validation";
import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { auditLog } from "../audit/log";
import { createDb } from "../db/client";
import { unitOfWork } from "../db/unit-of-work";
import {
  evalRounds,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
} from "../db/schema";
import { jsonColumn } from "../judging/json";
import { enqueueLlmJobs } from "../llm/enqueue";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor, services } from "../runtime/context";

type Round = typeof evalRounds.$inferSelect;
type Snapshot = typeof productSnapshots.$inferSelect;
type Db = ReturnType<typeof createDb>;

// Mirrors rounds.ts/reuse.ts: chunked writes keep every D1 batch well under
// the statement/variable caps regardless of queue size.
const INSERT_CHUNK_SIZE = 9;
// Each history pair contributes two binds (product_id + fingerprint), plus
// one project bind. Requested-id reads also include round/status binds.
const HISTORY_PAIR_CHUNK_SIZE = 40;
const REQUESTED_ID_CHUNK_SIZE = 90;

const resolveSchema = z
  .object({
    pair_ids: z.array(z.string().min(1)).min(1),
    action: z.enum(["rejudge", "reuse"]),
    reason: z.string().optional(),
  })
  .strict();

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Loads a round together with its project, scoped to the caller's tenant.
 * Same contract as rounds.ts: cross-tenant ids are indistinguishable from
 * missing rows (404). */
async function findOwningRound(
  db: Db,
  roundId: string,
  tenantId: string,
): Promise<{ round: Round; fingerprintFields: string[] } | null> {
  const rows = await db
    .select({ round: evalRounds, project: projects })
    .from(evalRounds)
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(evalRounds.id, roundId), eq(projects.tenantId, tenantId)))
    .limit(1);
  if (rows.length === 0) {
    return null;
  }
  let fingerprintFields: string[] = ["title", "category", "image_url", "price"];
  try {
    const parsed: unknown = JSON.parse(rows[0].project.fingerprintFields);
    if (Array.isArray(parsed) && parsed.every((f) => typeof f === "string")) {
      fingerprintFields = parsed;
    }
  } catch {
    // Keep the default on malformed config.
  }
  return { round: rows[0].round, fingerprintFields };
}

/** API shape for queue snapshots; attrs is parsed JSON (never a raw
 * string), matching the task payload convention. */
function serializeSnapshot(snapshot: Snapshot) {
  return {
    title: snapshot.title,
    category: snapshot.category,
    image_url: snapshot.imageUrl,
    price: snapshot.price,
    attrs: jsonColumn(snapshot.attrs),
  };
}

/** Flat record with the same keys the fingerprint canonicalizes over
 * (fingerprint.ts), so changed-field detection compares exactly the values
 * the fingerprint hashed. */
function fingerprintRecord(
  snapshot: Snapshot,
  productId: string,
): Record<string, unknown> {
  return {
    title: snapshot.title,
    category: snapshot.category,
    image_url: snapshot.imageUrl,
    price: snapshot.price,
    attrs: snapshot.attrs,
    product_id: productId,
  };
}

function canonicalValue(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  return value == null ? "" : String(value);
}

/** Names of the project's fingerprint fields whose canonical values differ
 * between the current and the previous snapshot, in configured field order
 * (fingerprint.ts semantics: null and "" are equivalent). */
function changedFields(
  fields: string[],
  current: Snapshot,
  previous: Snapshot,
  productId: string,
): string[] {
  const cur = fingerprintRecord(current, productId);
  const prev = fingerprintRecord(previous, productId);
  return fields.filter((f) => canonicalValue(cur, f) !== canonicalValue(prev, f));
}

/**
 * Invalidation review queue (M3).
 *
 * GET /api/rounds/:id/invalidations  (tenant_admin / project_manager)
 *
 * Lists the round's `invalidated` pairs for the PM review UI. Each item
 * carries the query text, the staged previous grade, the current snapshot,
 * the previous snapshot, and the changed fingerprint fields. The previous
 * snapshot is looked up as the most recently captured snapshot of the SAME
 * product in any OTHER round whose fingerprint equals the staged
 * `prev_fingerprint` — i.e. the snapshot the old label was finalized
 * against. A null `prev_fingerprint` (pre-M3 label) or an orphan fingerprint
 * (no matching snapshot) yields `previous_snapshot: null` and an empty
 * `changed_fields` (the UI shows "无历史快照" instead of a per-field diff).
 *
 * Read-only: any round status may be viewed; only resolve is draft-gated.
 */
app.get(
  "/rounds/:id/invalidations",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }

    const rows = await db
      .select({ pair: pairs, queryText: queries.text, snapshot: productSnapshots })
      .from(pairs)
      .innerJoin(queries, eq(pairs.queryId, queries.id))
      .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
      .where(and(eq(pairs.roundId, roundId), eq(pairs.status, "invalidated")))
      .orderBy(asc(pairs.id));

    // Query exact (product_id, fingerprint) pairs in bounded chunks. Chunking
    // independent IN lists would both exceed D1's bind cap at scale and lose
    // the pairing semantics when their unique-value counts differ.
    const historyPairs = rows.filter(
      (r): r is typeof r & { pair: typeof r.pair & { prevFingerprint: string } } =>
        r.pair.prevFingerprint !== null,
    );
    const previousByKey = new Map<string, Snapshot>();
    for (let i = 0; i < historyPairs.length; i += HISTORY_PAIR_CHUNK_SIZE) {
      const pairConditions = historyPairs
        .slice(i, i + HISTORY_PAIR_CHUNK_SIZE)
        .map(({ pair }) =>
          and(
            eq(productSnapshots.productId, pair.productId),
            eq(productSnapshots.fingerprint, pair.prevFingerprint),
          ),
        );
      const history = await db
        .select()
        .from(productSnapshots)
        .where(
          and(
            eq(productSnapshots.projectId, found.round.projectId),
            or(...pairConditions),
          ),
        );
      for (const snap of history) {
        // The current round's own snapshots are never "previous".
        if (snap.roundId === roundId) {
          continue;
        }
        const key = `${snap.productId}|${snap.fingerprint}`;
        const kept = previousByKey.get(key);
        if (
          !kept ||
          snap.capturedAt.getTime() > kept.capturedAt.getTime() ||
          (snap.capturedAt.getTime() === kept.capturedAt.getTime() &&
            snap.id > kept.id)
        ) {
          previousByKey.set(key, snap);
        }
      }
    }

    const items = rows.map(({ pair, queryText, snapshot }) => {
      const previous =
        pair.prevFingerprint === null
          ? null
          : (previousByKey.get(`${pair.productId}|${pair.prevFingerprint}`) ??
            null);
      return {
        pair_id: pair.id,
        query_text: queryText,
        product_id: pair.productId,
        prev_grade: pair.prevGrade,
        current_snapshot: serializeSnapshot(snapshot),
        previous_snapshot: previous ? serializeSnapshot(previous) : null,
        changed_fields: previous
          ? changedFields(found.fingerprintFields, snapshot, previous, pair.productId)
          : [],
      };
    });
    return c.json({ items });
  },
);

/**
 * POST /api/rounds/:id/invalidations/resolve  (tenant_admin / project_manager)
 * body { pair_ids: string[], action: 'rejudge' | 'reuse', reason?: string }
 *
 * Batch-resolves queued pairs of a DRAFT round (anything else is a 409
 * `round_not_draft` — the queue must be emptied before start, and a started
 * round's pairs are no longer the PM's to re-route here):
 *
 * - rejudge → the pair returns to `pending` for normal dispatch, the staged
 *   prev_grade/prev_fingerprint are cleared, and skip_reuse_detection is
 *   persistently set so later imports cannot undo the PM's decision; the
 *   pair also picks up LLM annotation jobs when the round's judging mode
 *   names configs (M7);
 * - reuse (exemption) → the pair is finalized in place with the staged
 *   grade: `reuse_flag=1`, a `source='reused'` judgment with reason
 *   `豁免复用：<理由>` (reason is required, else 400 `reason_required`), and
 *   the staging columns kept as history. Like automatic reuse, NO new gold
 *   label version is created — exemption is a reference, not a re-verdict.
 *
 * Only pairs of this round still sitting in the queue are resolvable; any
 * other requested id (unknown, another round's, or no longer invalidated)
 * is counted in `skipped` and left untouched.
 */
app.post(
  "/rounds/:id/invalidations/resolve",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", resolveSchema),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    if (found.round.status !== "draft") {
      return c.json({ error: "round_not_draft" }, 409);
    }

    const { pair_ids, action, reason } = c.req.valid("json");
    const reasonText = reason?.trim() ?? "";
    if (action === "reuse" && reasonText === "") {
      return c.json({ error: "reason_required" }, 400);
    }
    const userId = c.get("session").userId;

    // Only pairs of THIS round still sitting in the queue are resolvable.
    const requested = [...new Set(pair_ids)];
    const queued: Array<typeof pairs.$inferSelect> = [];
    for (let i = 0; i < requested.length; i += REQUESTED_ID_CHUNK_SIZE) {
      const chunk = requested.slice(i, i + REQUESTED_ID_CHUNK_SIZE);
      const rows = await db
        .select()
        .from(pairs)
        .where(
          and(
            eq(pairs.roundId, roundId),
            eq(pairs.status, "invalidated"),
            inArray(pairs.id, chunk),
          ),
        );
      queued.push(...rows);
    }

    if (action === "reuse") {
      // Exemption finalizes with the staged grade; an invalidated pair
      // always carries one (detectReuse stages it) — a null would be
      // corrupt staging, so such a pair is skipped defensively.
      const exempt = queued.filter(
        (p): p is typeof p & { prevGrade: number } => p.prevGrade !== null,
      );
      const judgmentReason = `豁免复用：${reasonText}`;
      let resolved = 0;
      for (let i = 0; i < exempt.length; i += INSERT_CHUNK_SIZE) {
        const chunk = exempt.slice(i, i + INSERT_CHUNK_SIZE);
        const results = await unitOfWork(db, (tx) =>
          chunk.flatMap((p) => [
            // The INSERT runs first and only while the pair is still queued;
            // the guarded UPDATE then claims the transition. Both are in one
            // D1 batch, so a losing request writes neither judgment nor state.
            // NOTE: drizzle emits the target column list in SCHEMA-definition
            // order (…, reason, confidence, judge_id, llm_config_id, created_at),
            // so the SELECT's third NULL fills the M9 confidence — NULL for
            // exempt votes — and the second NULL fills the M7 llm_config_id.
            tx.insert(judgments).select(sql`
              SELECT ${crypto.randomUUID()}, id, NULL, 'reused', prev_grade,
                ${judgmentReason}, NULL, NULL, NULL, unixepoch()
              FROM "pairs"
              WHERE id = ${p.id} AND status = 'invalidated' AND prev_grade IS NOT NULL
            `),
            tx
              .update(pairs)
              .set({ status: "finalized", reuseFlag: 1 })
              .where(
                and(
                  eq(pairs.id, p.id),
                  eq(pairs.status, "invalidated"),
                  isNotNull(pairs.prevGrade),
                ),
              ),
          ]),
        );
        for (let j = 0; j < chunk.length; j++) {
          resolved += results[j * 2 + 1].changes;
        }
      }
      await auditLog(db, {
        tenantId,
        projectId: found.round.projectId,
        userId,
        action: "invalidation.reuse",
        entity: "pair",
        detail: {
          round_id: roundId,
          pair_ids: requested,
          resolved,
          skipped: requested.length - resolved,
          reason: reasonText,
        },
      });
      return c.json({
        resolved,
        skipped: requested.length - resolved,
      });
    }

    let resolved = 0;
    const rejudgedPairIds: string[] = [];
    for (let i = 0; i < queued.length; i += INSERT_CHUNK_SIZE) {
      const chunk = queued.slice(i, i + INSERT_CHUNK_SIZE);
      const results = await unitOfWork(db, (tx) =>
        chunk.map((p) =>
          tx
            .update(pairs)
            .set({
              status: "pending",
              prevGrade: null,
              prevFingerprint: null,
              skipReuseDetection: 1,
            })
            .where(and(eq(pairs.id, p.id), eq(pairs.status, "invalidated"))),
        ),
      );
      results.forEach((result, j) => {
        resolved += result.changes;
        if (result.changes > 0) rejudgedPairIds.push(chunk[j].id);
      });
    }
    // M7: a rejudged pair is pending again — enqueue its LLM annotation
    // jobs when the round's judging mode names configs (no-op for human
    // rounds and when the queue binding is missing).
    await enqueueLlmJobs(
      db,
      services(c).queues.llmAnnotate,
      roundId,
      rejudgedPairIds,
    );
    await auditLog(db, {
      tenantId,
      projectId: found.round.projectId,
      userId,
      action: "invalidation.rejudge",
      entity: "pair",
      detail: {
        round_id: roundId,
        pair_ids: requested,
        resolved,
        skipped: requested.length - resolved,
      },
    });
    return c.json({
      resolved,
      skipped: requested.length - resolved,
    });
  },
);

export default app;
