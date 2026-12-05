import { and, asc, desc, eq, gte, inArray, ne, notExists, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "../validation";
import { createDb } from "../db/client";
import {
  assignments,
  evalRounds,
  goldenResults,
  goldenTasks,
  judgments,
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
import {
  getQualification,
  hasDispatchMembership,
} from "../judging/qualification";
import { dbFor } from "../runtime/context";

type Db = ReturnType<typeof createDb>;

/** Bounded retry: a racing writer can fill a candidate pair between our
 * selection and the conditional INSERT below, in which case the INSERT
 * affects 0 rows and we move on to the next candidate. Five attempts bound
 * the cost. */
const MAX_CLAIM_ATTEMPTS = 5;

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
  roundId: string;
}

/** First eligible pair of a project's rating rounds, in ascending pair id
 * order. Eligible: round status 'rating', pair status pending/rating, fewer
 * live (non-expired) assignments than its required human votes, and none
 * from this user. Expired assignments (M8 cron reclaim) free the pair's
 * quota for other raters; the same-user check still sees them, so a pair
 * is never re-dispatched to a rater who already holds a row for it. */
async function pickCandidate(
  db: Db,
  projectId: string,
  userId: string,
): Promise<Candidate | null> {
  const rows = await db
    .select({ pairId: pairs.id, roundId: evalRounds.id })
    .from(pairs)
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .leftJoin(
      assignments,
      and(eq(assignments.pairId, pairs.id), ne(assignments.status, "expired")),
    )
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
    .having(sql`count(${assignments.id}) < ${pairs.humanVotesRequired}`)
    .orderBy(asc(pairs.id))
    .limit(1);
  return rows.length > 0 ? { pairId: rows[0].pairId, roundId: rows[0].roundId } : null;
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
  roundId: string | null,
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
    roundId,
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

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

type TaskBody = {
  task: ReturnType<typeof serializeTask> | ReturnType<typeof serializeGoldenTask> | null;
};

/** Atomically claim one assignment on the given pair. The INSERT is a single
 * conditional statement: it only takes effect while the pair has fewer live
 * (non-expired) assignments than its required human votes, and derives seq
 * from COUNT(*) + 1 over ALL of the pair's rows in the same statement, so
 * concurrent claims can neither overflow the cap nor duplicate seq (expired
 * rows keep their seq, so new claims must count them for the sequence even
 * though they no longer fill the cap). Returns the affected-row count
 * (0 = pair already full). */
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
    WHERE (SELECT COUNT(*) FROM "assignments" WHERE "pair_id" = ${pairId}
        AND "status" != 'expired') <
      (SELECT "human_votes_required" FROM "pairs" WHERE "id" = ${pairId})
  `);
  return result.meta.changes;
}

async function claimTask(
  db: Db,
  projectId: string,
  userId: string,
  levels: number,
  firstCandidate: Candidate | null,
): Promise<TaskBody> {
  for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
    // Attempt 0 uses the same candidate that gave a just-served golden task
    // its round attribution. Later attempts re-pick after a dispatch race.
    const candidate =
      attempt === 0 ? firstCandidate : await pickCandidate(db, projectId, userId);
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
 * project; pair status is pending or rating; fewer live (non-expired)
 * assignments than required human votes exist on the pair; and the caller
 * has none (of any status).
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
  const db = dbFor(c);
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

  // Select the ordinary dispatch candidate before mixing. If a golden task
  // is served instead, its durable QC attribution is this candidate's round;
  // with no dispatchable rating-round pair it remains explicitly null.
  const candidate = await pickCandidate(db, projectId, userId);

  if (Math.random() < qc.goldenMixRatio) {
    const golden = await claimGoldenTask(
      db,
      projectId,
      userId,
      levels,
      candidate?.roundId ?? null,
    );
    if (golden) {
      return c.json(golden);
    }
  }

  return c.json(await claimTask(db, projectId, userId, levels, candidate));
});

const myAssignmentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  status: z.enum(["assigned", "submitted", "expired"]).optional(),
});

/**
 * The caller's own assignment history in a project (spec §E): pair-bound
 * initial/resample rows plus golden rows. Golden tasks are folded into
 * source="initial" and their `correct` flag is never selected — the rater
 * must not be able to tell probes apart from real work (anti-pollution).
 * Grades and reasons come from judgments (pair rows) or golden_results
 * (golden rows); the reason matters — a null reason on a low grade would
 * identify the row as a probe, since pair submissions require reasons
 * below grade 2. Pre-0013 golden rows have no stored reason and stay null.
 */
app.get(
  "/projects/:id/my/assignments",
  zValidator("query", myAssignmentsQuerySchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");
    const userId = c.get("session").userId;
    const { limit, offset, status } = c.req.valid("query");

    const owned = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
      .limit(1);
    if (owned.length === 0) {
      return c.json({ error: "not_found" }, 404);
    }

    const pairConds = [
      eq(assignments.userId, userId),
      inArray(assignments.kind, ["initial", "resample"]),
      eq(evalRounds.projectId, projectId),
    ];
    if (status) pairConds.push(eq(assignments.status, status));
    const pairRows = await db
      .select({
        assignmentId: assignments.id,
        status: assignments.status,
        kind: assignments.kind,
        assignedAt: assignments.assignedAt,
        submittedAt: assignments.submittedAt,
        queryText: queries.text,
        productTitle: productSnapshots.title,
        grade: judgments.grade,
        reason: judgments.reason,
      })
      .from(assignments)
      .innerJoin(pairs, eq(assignments.pairId, pairs.id))
      .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
      .innerJoin(queries, eq(pairs.queryId, queries.id))
      .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
      .leftJoin(
        judgments,
        and(
          eq(judgments.assignmentId, assignments.id),
          inArray(judgments.source, ["human", "resample"]),
        ),
      )
      .where(and(...pairConds));

    const goldenConds = [
      eq(assignments.userId, userId),
      eq(assignments.kind, "golden"),
      eq(goldenTasks.projectId, projectId),
    ];
    if (status) goldenConds.push(eq(assignments.status, status));
    const goldenRows = await db
      .select({
        assignmentId: assignments.id,
        status: assignments.status,
        assignedAt: assignments.assignedAt,
        submittedAt: assignments.submittedAt,
        queryText: queries.text,
        productId: goldenTasks.productId,
        grade: goldenResults.grade,
        reason: goldenResults.reason,
      })
      .from(assignments)
      .innerJoin(goldenTasks, eq(assignments.goldenTaskId, goldenTasks.id))
      .innerJoin(queries, eq(goldenTasks.queryId, queries.id))
      .leftJoin(goldenResults, eq(goldenResults.assignmentId, assignments.id))
      .where(and(...goldenConds));

    const goldenMapped = await Promise.all(
      goldenRows.map(async (r) => ({
        assignment_id: r.assignmentId,
        status: r.status,
        source: "initial" as const,
        query_text: r.queryText,
        product_title: (await latestSnapshot(db, projectId, r.productId))?.title ?? null,
        grade: r.grade,
        reason: r.reason,
        assigned_at: r.assignedAt,
        submitted_at: r.submittedAt,
      })),
    );

    const merged = [
      ...pairRows.map((r) => ({
        assignment_id: r.assignmentId,
        status: r.status,
        source: r.kind as "initial" | "resample",
        query_text: r.queryText,
        product_title: r.productTitle as string | null,
        grade: r.grade,
        reason: r.reason,
        assigned_at: r.assignedAt,
        submitted_at: r.submittedAt,
      })),
      ...goldenMapped,
    ].sort((x, y) => {
      const t = y.assigned_at.getTime() - x.assigned_at.getTime();
      return t !== 0 ? t : x.assignment_id < y.assignment_id ? -1 : 1;
    });

    const total = merged.length;
    const page = merged.slice(offset, offset + limit).map((r) => ({
      ...r,
      assigned_at: r.assigned_at.toISOString(),
      submitted_at: r.submitted_at ? r.submitted_at.toISOString() : null,
    }));
    return c.json({ assignments: page, total });
  },
);

export default app;
