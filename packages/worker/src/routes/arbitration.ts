import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import { Hono } from "hono";
import { auditLog } from "../audit/log";
import { createDb } from "../db/client";
import { unitOfWork } from "../db/unit-of-work";
import {
  arbitrations,
  evalRounds,
  judgments,
  llmConfigs,
  pairs,
  productSnapshots,
  projects,
  queries,
} from "../db/schema";
import { checkLlmBreaker, parseQcConfig } from "../judging/breaker";
import { finalizePair } from "../judging/finalize";
import { parseLevels, validateGrade } from "../judging/grading";
import { jsonColumn } from "../judging/json";
import { syncRoundStatus } from "../judging/round-status";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = ReturnType<typeof createDb>;

const ARBITRATOR_ROLES = ["arbitrator", "tenant_admin", "project_manager"] as const;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Loads the pair together with its round and owning project, scoped to the
 * caller's tenant. Returns null for unknown or cross-tenant ids so both are
 * indistinguishable (404). */
async function loadPairContext(db: Db, pairId: string, tenantId: string) {
  const rows = await db
    .select({
      pair: pairs,
      roundId: evalRounds.id,
      projectId: projects.id,
      gradingConfig: projects.gradingConfig,
      qcConfig: projects.qcConfig,
    })
    .from(pairs)
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(pairs.id, pairId), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows[0] ?? null;
}

/** The pair's initial human/LLM votes, oldest first. A pair only reaches
 * `arbitration` after both exist and disagree. */
async function loadVoteJudgments(db: Db, pairId: string) {
  return db
    .select({
      assignmentId: judgments.assignmentId,
      judgeId: judgments.judgeId,
      grade: judgments.grade,
      reason: judgments.reason,
      source: judgments.source,
      llmConfigId: judgments.llmConfigId,
    })
    .from(judgments)
    .where(
      and(eq(judgments.pairId, pairId), inArray(judgments.source, ["human", "llm"])),
    )
    // Defensive histories can contain a late third vote; arbitration always
    // sees exactly the first two ballots that resolved the pair.
    .orderBy(asc(judgments.createdAt), asc(judgments.id))
    .limit(2);
}

/** True when `err` is the D1 unique-constraint rejection from the
 *  arbitrations partial unique index — i.e. a concurrent submit committed
 *  the pair's active ruling first. Drizzle wraps D1 errors as "Failed
 *  query: ..." with the real message in the cause chain, so walk it. */
function isActiveArbitrationConflict(err: unknown): boolean {
  const messages: string[] = [];
  let current: unknown = err;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  const text = messages.join("\n");
  return (
    text.includes("UNIQUE constraint failed") &&
    text.includes("arbitrations.pair_id")
  );
}

/** Fisher–Yates shuffle; the A/B order is deliberately NOT persisted, so
 * every response assigns the labels independently. */
function shuffled<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Blind arbitration (Task 7).
 *
 * GET /api/projects/:id/arbitration/next
 *
 * Serves the first arbitration pair of the project whose human and
 * resample judges exclude the caller (Review Focus 3: nobody arbitrates
 * their own judgment — including a resample re-grade that reflowed the
 * pair). The two initial judgments are serialized as anonymous A/B
 * slots — freshly shuffled per request, with no judge or assignment
 * identifier anywhere in the payload (Review Focus 1). No eligible pair →
 * 200 { case: null }.
 *
 * POST /api/arbitration/:pairId/submit  body { grade, reason }
 *
 * The reason is always required — an override must be auditable. The grade
 * is validated against the project's grading levels. The pair must be in
 * `arbitration`; the caller must not be one of its participants (initial
 * or resample judge). The
 * writes run as one D1 batch (arbitration record overruled by the two
 * initial assignments + the arbitration judgment), then finalizePair
 * applies the verdict to the gold labels and syncRoundStatus may complete
 * the round when its last pair is resolved.
 */
app.get(
  "/projects/:id/arbitration/next",
  requireRole(...ARBITRATOR_ROLES),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");
    const userId = c.get("session").userId;

    const owned = await db
      .select({ id: projects.id, gradingConfig: projects.gradingConfig })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
      .limit(1);
    if (owned.length === 0) {
      return c.json({ error: "not_found" }, 404);
    }
    const levels = parseLevels(owned[0].gradingConfig);

    const candidates = await db
      .select({ pairId: pairs.id })
      .from(pairs)
      .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
      .where(
        and(
          eq(evalRounds.projectId, projectId),
          eq(pairs.status, "arbitration"),
          notExists(
            db
              .select({ one: sql`1` })
              .from(judgments)
              .where(
                and(
                  eq(judgments.pairId, pairs.id),
                  // M4: resample judges are participants too — a pair
                  // reflowed by a resample overturn must never be served
                  // to the rater who overturned it.
                  inArray(judgments.source, ["human", "resample"]),
                  eq(judgments.judgeId, userId),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(pairs.id))
      .limit(1);
    if (candidates.length === 0) {
      return c.json({ case: null });
    }
    const pairId = candidates[0].pairId;

    const details = await db
      .select({ queryText: queries.text, snapshot: productSnapshots })
      .from(pairs)
      .innerJoin(queries, eq(pairs.queryId, queries.id))
      .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
      .where(eq(pairs.id, pairId))
      .limit(1);
    if (details.length === 0) {
      return c.json({ case: null });
    }

    const votes = await loadVoteJudgments(db, pairId);
    const labels = ["A", "B"] as const;
    const blind = shuffled(votes).map((j, i) => ({
      label: labels[i] ?? labels[labels.length - 1],
      grade: j.grade,
      reason: j.reason,
    }));

    return c.json({
      case: {
        pair_id: pairId,
        query: { text: details[0].queryText },
        product: {
          title: details[0].snapshot.title,
          category: details[0].snapshot.category,
          image_url: details[0].snapshot.imageUrl,
          price: details[0].snapshot.price,
          attrs: jsonColumn(details[0].snapshot.attrs),
        },
        judgments: blind,
        grading: { levels },
      },
    });
  },
);

app.post(
  "/arbitration/:pairId/submit",
  requireRole(...ARBITRATOR_ROLES),
  async (c) => {
    const db = dbFor(c);
    const pairId = c.req.param("pairId") ?? "";
    const tenantId = c.get("tenantId");
    const userId = c.get("session").userId;

    const ctx = await loadPairContext(db, pairId, tenantId);
    if (!ctx) {
      return c.json({ error: "not_found" }, 404);
    }
    if (ctx.pair.status !== "arbitration") {
      return c.json({ error: "not_arbitration" }, 409);
    }

    const votes = await loadVoteJudgments(db, pairId);
    // Self-arbitration guard (M2, extended in M4): every participant —
    // initial judges and resample judges alike — is barred from ruling on
    // the pair.
    const participants = await db
      .select({ judgeId: judgments.judgeId })
      .from(judgments)
      .where(
        and(
          eq(judgments.pairId, pairId),
          inArray(judgments.source, ["human", "resample"]),
        ),
      );
    if (participants.some((j) => j.judgeId === userId)) {
      return c.json({ error: "forbidden" }, 403);
    }

    let body: unknown = null;
    try {
      body = await c.req.json();
    } catch {
      body = null;
    }
    const payload = (body ?? {}) as { grade?: unknown; reason?: unknown };

    const grade = validateGrade(payload.grade, parseLevels(ctx.gradingConfig));
    if (grade === null) {
      return c.json({ error: "invalid_grade" }, 400);
    }
    const reason =
      typeof payload.reason === "string" && payload.reason.trim() !== ""
        ? payload.reason
        : null;
    if (reason === null) {
      return c.json({ error: "reason_required" }, 400);
    }

    const overruled = votes
      .map((j) => j.assignmentId)
      .filter((id): id is string => id !== null);
    const overturnedLlmConfigIds = [
      ...new Set(
        votes.flatMap((vote) =>
          vote.source === "llm" && vote.llmConfigId !== null && vote.grade !== grade
            ? [vote.llmConfigId]
            : [],
        ),
      ),
    ];

    const arbitrationId = crypto.randomUUID();
    try {
      await unitOfWork(db, (tx) => [
        tx.insert(arbitrations).values({
          id: arbitrationId,
          pairId,
          arbitratorId: userId,
          grade,
          reason,
          overruledAssignmentIds: JSON.stringify(overruled),
        }),
        tx.insert(judgments).values({
          id: crypto.randomUUID(),
          pairId,
          assignmentId: null,
          source: "arbitration",
          grade,
          reason,
          judgeId: userId,
        }),
      ]);
    } catch (error) {
      // A concurrent submit won the race and committed the pair's active
      // ruling first: the partial unique index rejected this whole batch
      // (arbitration row AND judgment roll back together). Answer with the
      // established duplicate-submit contract instead of a bare 500.
      if (isActiveArbitrationConflict(error)) {
        return c.json({ error: "not_arbitration" }, 409);
      }
      throw error;
    }

    const finalization = await finalizePair(db, pairId, grade, "arbitration");
    if (finalization.alreadyFinalized) {
      // A concurrent submission won after this request's initial status
      // check. Match the established duplicate-submit response; only the
      // winner's decision becomes the gold label.
      return c.json({ error: "not_arbitration" }, 409);
    }
    await syncRoundStatus(db, ctx.roundId);
    await auditLog(db, {
      tenantId,
      projectId: ctx.projectId,
      userId,
      action: "arbitration.submit",
      entity: "arbitration",
      entityId: arbitrationId,
      detail: { pair_id: pairId, grade },
    });

    if (overturnedLlmConfigIds.length > 0) {
      const config = parseQcConfig(ctx.qcConfig).llmBreaker;
      for (const llmConfigId of overturnedLlmConfigIds) {
        try {
          const verdict = await checkLlmBreaker(db, ctx.projectId, llmConfigId, config);
          if (!verdict.triggered) continue;
          if (config.action === "suspend") {
            await db
              .update(llmConfigs)
              .set({ enabled: 0, updatedAt: new Date() })
              .where(
                and(eq(llmConfigs.id, llmConfigId), eq(llmConfigs.projectId, ctx.projectId)),
              );
          }
          await auditLog(db, {
            tenantId,
            projectId: ctx.projectId,
            userId,
            action: `llm_breaker.${config.action}`,
            entity: "llm_config",
            entityId: llmConfigId,
            detail: {
              pair_id: pairId,
              overturned: verdict.overturned,
              total: verdict.total,
              window_size: config.windowSize,
              max_overturn_rate: config.maxOverturnRate,
            },
          });
        } catch (error) {
          // The ruling is already committed. Breaker telemetry/enforcement is
          // best-effort per config: log the failure and still process the rest.
          console.error(`llm breaker processing failed (config=${llmConfigId}):`, error);
        }
      }
    }
    return c.json({ result: "arbitrated" });
  },
);

export default app;
