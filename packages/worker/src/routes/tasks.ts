import { and, asc, desc, eq, gte, inArray, notExists, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import {
  assignments,
  evalRounds,
  goldenResults,
  goldenTasks,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
} from "../db/schema";
import { requireAuth } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { parseQcConfig } from "../judging/breaker";
import { parseLevels } from "../judging/grading";
import { jsonColumn } from "../judging/json";
import { getQualification } from "../judging/qualification";

type Db = ReturnType<typeof createDb>;

/** Bounded retry: a racing writer can fill a candidate pair between our
 * selection and the conditional INSERT below, in which case the INSERT
 * affects 0 rows and we move on to the next candidate. Five attempts bound
 * the cost. */
const MAX_CLAIM_ATTEMPTS = 5;

/** Pair eligibility for double-blind dispatch: each pair is judged by at
 * most two distinct users. Enforced atomically by the conditional INSERT in
 * claimTask (single statement: insert only when COUNT < 2), so concurrent
 * claims cannot push a pair past the cap. */
const MAX_ASSIGNMENTS_PER_PAIR = 2;

const PAIR_STATUSES = ["pending", "rating"] as const;

function isPairUserUniqueConflict(err: unknown): boolean {
  // drizzle wraps D1 errors as "Failed query: ..." with the real message in
  // the cause chain, so walk it instead of reading only the outer message.
  const messages: string[] = [];
  let current: unknown = err;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  const text = messages.join("\n");
  return (
    text.includes("UNIQUE constraint failed") &&
    text.includes("assignments.pair_id") &&
    text.includes("assignments.user_id")
  );
}

interface Candidate {
  pairId: string;
}

/** First eligible pair of a project's rating rounds, in ascending pair id
 * order. Eligible: round status 'rating', pair status pending/rating, fewer
 * than two assignments in total, and none from this user. */
async function pickCandidate(
  db: Db,
  projectId: string,
  userId: string,
): Promise<Candidate | null> {
  const rows = await db
    .select({ pairId: pairs.id })
    .from(pairs)
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .leftJoin(assignments, eq(assignments.pairId, pairs.id))
    .where(
      and(
        eq(evalRounds.projectId, projectId),
        eq(evalRounds.status, "rating"),
        inArray(pairs.status, PAIR_STATUSES),
        notExists(
          db
            .select({ one: sql`1` })
            .from(assignments)
            .where(
              and(
                eq(assignments.pairId, pairs.id),
                eq(assignments.userId, userId),
              ),
            ),
        ),
      ),
    )
    .groupBy(pairs.id)
    .having(sql`count(${assignments.id}) < ${MAX_ASSIGNMENTS_PER_PAIR}`)
    .orderBy(asc(pairs.id))
    .limit(1);
  return rows.length > 0 ? { pairId: rows[0].pairId } : null;
}

interface PairDetails {
  pair: typeof pairs.$inferSelect;
  queryText: string;
  snapshot: typeof productSnapshots.$inferSelect;
}

async function loadPairDetails(db: Db, pairId: string): Promise<PairDetails | null> {
  const rows = await db
    .select({ pair: pairs, queryText: queries.text, snapshot: productSnapshots })
    .from(pairs)
    .innerJoin(queries, eq(pairs.queryId, queries.id))
    .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
    .where(eq(pairs.id, pairId))
    .limit(1);
  return rows.length > 0
    ? { pair: rows[0].pair, queryText: rows[0].queryText, snapshot: rows[0].snapshot }
    : null;
}

/** Double-blind task payload: judge identity is never serialized (Review
 * Focus 1). Field names match the API contract verbatim. */
function serializeTask(details: PairDetails, assignmentId: string, levels: number) {
  return {
    assignment_id: assignmentId,
    pair: { id: details.pair.id, rank: details.pair.rank },
    query: { text: details.queryText },
    product: {
      title: details.snapshot.title,
      category: details.snapshot.category,
      image_url: details.snapshot.imageUrl,
      price: details.snapshot.price,
      attrs: jsonColumn(details.snapshot.attrs),
    },
    grading: { levels },
  };
}

/** A golden task must stay indistinguishable from a pair task (Review
 * Focus 1), so its product always carries the same five keys — nulls when
 * the project has no snapshot of the product. */
function serializeGoldenProduct(snapshot: typeof productSnapshots.$inferSelect | null) {
  return {
    title: snapshot?.title ?? null,
    category: snapshot?.category ?? null,
    image_url: snapshot?.imageUrl ?? null,
    price: snapshot?.price ?? null,
    attrs: snapshot ? jsonColumn(snapshot.attrs) : null,
  };
}

/** Golden in-task payload: the exact key set (and nesting) of a pair task.
 * The pair slot carries the golden task id and a placeholder rank — both
 * opaque to the rater — so the response gives no hint of the task's kind. */
function serializeGoldenTask(
  candidate: GoldenCandidate,
  snapshot: typeof productSnapshots.$inferSelect | null,
  assignmentId: string,
  levels: number,
) {
  return {
    assignment_id: assignmentId,
    pair: { id: candidate.task.id, rank: 1 },
    query: { text: candidate.queryText },
    product: serializeGoldenProduct(snapshot),
    grading: { levels },
  };
}

interface GoldenCandidate {
  task: typeof goldenTasks.$inferSelect;
  queryText: string;
}

/** Golden tasks are re-served to the same rater only after this window. */
const GOLDEN_REPEAT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** First eligible golden task for in-task mixing: active in this project,
 * and no golden_results row from this user within the last 30 days. Lowest
 * use_count first (ties: earliest created, then id). */
async function pickGoldenCandidate(
  db: Db,
  projectId: string,
  userId: string,
): Promise<GoldenCandidate | null> {
  const cutoff = new Date(Date.now() - GOLDEN_REPEAT_WINDOW_MS);
  const rows = await db
    .select({ task: goldenTasks, queryText: queries.text })
    .from(goldenTasks)
    .innerJoin(queries, eq(goldenTasks.queryId, queries.id))
    .where(
      and(
        eq(goldenTasks.projectId, projectId),
        eq(goldenTasks.active, 1),
        notExists(
          db
            .select({ one: sql`1` })
            .from(goldenResults)
            .where(
              and(
                eq(goldenResults.goldenTaskId, goldenTasks.id),
                eq(goldenResults.userId, userId),
                gte(goldenResults.createdAt, cutoff),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(goldenTasks.useCount), asc(goldenTasks.createdAt), asc(goldenTasks.id))
    .limit(1);
  return rows[0] ?? null;
}

/** The project's most recently captured snapshot of one product
 * (captured_at DESC, id DESC tiebreak — the same rule as the golden bank
 * and the exam flow). */
async function latestSnapshot(
  db: Db,
  projectId: string,
  productId: string,
): Promise<typeof productSnapshots.$inferSelect | null> {
  const rows = await db
    .select()
    .from(productSnapshots)
    .where(
      and(
        eq(productSnapshots.projectId, projectId),
        eq(productSnapshots.productId, productId),
      ),
    )
    .orderBy(desc(productSnapshots.capturedAt), desc(productSnapshots.id))
    .limit(1);
  return rows[0] ?? null;
}

/** Creates a kind='golden' assignment (pair_id null) and returns it in the
 * pair-task payload shape. Returns null when no golden task is eligible,
 * so the caller falls back to normal pair dispatch. */
async function claimGoldenTask(
  db: Db,
  projectId: string,
  userId: string,
  levels: number,
): Promise<TaskBody | null> {
  const candidate = await pickGoldenCandidate(db, projectId, userId);
  if (!candidate) {
    return null;
  }
  const snapshot = await latestSnapshot(db, projectId, candidate.task.productId);
  const assignmentId = crypto.randomUUID();
  await db.insert(assignments).values({
    id: assignmentId,
    pairId: null,
    userId,
    kind: "golden",
    seq: 1,
    status: "assigned",
    goldenTaskId: candidate.task.id,
  });
  return { task: serializeGoldenTask(candidate, snapshot, assignmentId, levels) };
}

/** M4 resample priority: the caller's oldest outstanding resample
 * assignment in this project, served in the exact pair-task payload shape
 * (Review Focus 1: the response gives no hint of the assignment's kind).
 * Runs before golden mixing — re-evaluation is time-critical. Returns null
 * when the caller has no pending resample assignment. */
async function claimResampleTask(
  db: Db,
  projectId: string,
  userId: string,
  levels: number,
): Promise<TaskBody | null> {
  const rows = await db
    .select({ assignmentId: assignments.id, pairId: assignments.pairId })
    .from(assignments)
    .innerJoin(pairs, eq(assignments.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(
      and(
        eq(evalRounds.projectId, projectId),
        eq(assignments.userId, userId),
        eq(assignments.kind, "resample"),
        eq(assignments.status, "assigned"),
      ),
    )
    .orderBy(asc(assignments.assignedAt), asc(assignments.id))
    .limit(1);
  const row = rows[0];
  if (!row || row.pairId === null) {
    return null;
  }
  const details = await loadPairDetails(db, row.pairId);
  if (!details) {
    return null;
  }
  return { task: serializeTask(details, row.assignmentId, levels) };
}

/** Dispatch membership (M4): a rater membership scoped to this project or
 * to the whole tenant, or a tenant-level admin/PM membership. Arbitrators
 * and membership-less users get a 403. */
async function hasDispatchMembership(
  db: Db,
  tenantId: string,
  userId: string,
  projectId: string,
): Promise<boolean> {
  const rows = await db
    .select({ role: memberships.role, projectId: memberships.projectId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.tenantId, tenantId)));
  return rows.some(
    (m) =>
      m.role === "tenant_admin" ||
      m.role === "project_manager" ||
      (m.role === "rater" && (m.projectId === null || m.projectId === projectId)),
  );
}

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

type TaskBody = {
  task: ReturnType<typeof serializeTask> | ReturnType<typeof serializeGoldenTask> | null;
};

/** Atomically claim one assignment on the given pair. The INSERT is a single
 * conditional statement: it only takes effect while the pair has fewer than
 * two assignments, and derives seq from COUNT(*) + 1 in the same statement,
 * so concurrent claims can neither overflow the cap nor duplicate seq.
 * Returns the affected-row count (0 = pair already full). */
async function insertClaim(
  db: Db,
  assignmentId: string,
  pairId: string,
  userId: string,
): Promise<number> {
  const result = await db.run(sql`
    INSERT INTO "assignments" (id, pair_id, user_id, kind, seq, status, assigned_at)
    SELECT ${assignmentId}, ${pairId}, ${userId}, 'initial',
      (SELECT COUNT(*) FROM "assignments" WHERE "pair_id" = ${pairId}) + 1,
      'assigned', unixepoch()
    WHERE (SELECT COUNT(*) FROM "assignments" WHERE "pair_id" = ${pairId}) < ${MAX_ASSIGNMENTS_PER_PAIR}
  `);
  return result.meta.changes;
}

async function claimTask(
  db: Db,
  projectId: string,
  userId: string,
  levels: number,
): Promise<TaskBody> {
  for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
    const candidate = await pickCandidate(db, projectId, userId);
    if (!candidate) {
      return { task: null };
    }

    const details = await loadPairDetails(db, candidate.pairId);
    if (!details) {
      continue; // pair vanished mid-flight (e.g. round deleted); try again
    }

    const assignmentId = crypto.randomUUID();
    try {
      const inserted = await insertClaim(db, assignmentId, candidate.pairId, userId);
      if (inserted === 0) {
        // A racing writer filled the pair after our selection: try the next
        // candidate. The bounded retry loop above bounds the cost.
        continue;
      }
      return { task: serializeTask(details, assignmentId, levels) };
    } catch (err) {
      if (!isPairUserUniqueConflict(err)) {
        throw err;
      }
      // Same-user conflict: the racing claim already exists — return it.
      const existing = await db
        .select({ id: assignments.id })
        .from(assignments)
        .where(
          and(
            eq(assignments.pairId, candidate.pairId),
            eq(assignments.userId, userId),
          ),
        )
        .limit(1);
      if (existing.length > 0) {
        return { task: serializeTask(details, existing[0].id, levels) };
      }
      // Conflict row gone before we could read it: fall through to retry.
    }
  }

  return { task: null };
}

/**
 * Atomic task dispatch (M4: gated by membership + rater qualification).
 *
 * GET /api/projects/:id/tasks/next
 *
 * Gate (M4): the caller must hold a rater membership scoped to this
 * project or to the tenant, or a tenant-level admin/PM membership —
 * otherwise 403. On top of that, getQualification must be 'qualified';
 * admin/PM are NOT exempt (they qualify through the same exam). A member
 * whose qualification is 'required' or 'suspended' gets
 * `200 { task: null, qualification }` so the frontend can route them to
 * the exam or show the suspension notice.
 *
 * Golden mixing (M4): before claiming a pair, the dispatcher rolls the
 * project's goldenMixRatio; on a hit it tries to serve an eligible golden
 * task (active, not answered by this user within 30 days, lowest
 * use_count first) as a kind='golden' assignment whose payload is
 * key-for-key identical to a pair task. No eligible candidate → normal
 * dispatch.
 *
 * Resample priority (M4): before the golden roll, the caller's oldest
 * outstanding kind='resample' assignment (if any) is served in the same
 * pair-task payload shape — re-evaluation of finished rounds is
 * time-critical and must not wait behind mixing.
 *
 * Claims the first eligible pair for the caller and returns it. Eligibility:
 * the pair belongs to a round with status 'rating' of the caller's tenant's
 * project; pair status is pending or rating; fewer than two assignments
 * exist on the pair; and the caller has none.
 *
 * The claim itself is a single conditional INSERT: the statement only takes
 * effect while the pair's assignment count is below two and derives seq as
 * COUNT(*) + 1 in the same statement, so the cap and the sequence are
 * atomic — concurrent claims can neither push a pair past two assignments
 * nor produce duplicate seq values. If the INSERT affects 0 rows (a racing
 * writer filled the pair after selection), the dispatcher moves on to the
 * next candidate, bounded by MAX_CLAIM_ATTEMPTS.
 *
 * Same-user concurrency: a racing duplicate claim hits the
 * (pair_id, user_id) unique index; the conflict means this user already
 * holds the claim, so the existing assignment is returned instead of
 * creating a second one.
 *
 * No eligible pair → 200 { task: null }.
 */
app.get("/projects/:id/tasks/next", async (c) => {
  const db = createDb(c.env);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");
  const userId = c.get("session").userId;

  const owned = await db
    .select({
      id: projects.id,
      gradingConfig: projects.gradingConfig,
      qcConfig: projects.qcConfig,
    })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
    .limit(1);
  if (owned.length === 0) {
    return c.json({ error: "not_found" }, 404);
  }

  if (!(await hasDispatchMembership(db, tenantId, userId, projectId))) {
    return c.json({ error: "forbidden" }, 403);
  }

  const qualification = await getQualification(db, projectId, userId);
  if (qualification !== "qualified") {
    return c.json({ task: null, qualification });
  }

  const levels = parseLevels(owned[0].gradingConfig);
  const qc = parseQcConfig(owned[0].qcConfig);

  const resample = await claimResampleTask(db, projectId, userId, levels);
  if (resample) {
    return c.json(resample);
  }

  if (Math.random() < qc.goldenMixRatio) {
    const golden = await claimGoldenTask(db, projectId, userId, levels);
    if (golden) {
      return c.json(golden);
    }
  }

  return c.json(await claimTask(db, projectId, userId, levels));
});

export default app;
