import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import {
  assignments,
  evalRounds,
  pairs,
  productSnapshots,
  projects,
  queries,
} from "../db/schema";
import { requireAuth } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";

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

function parseLevels(raw: string): number {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && "levels" in parsed) {
      const levels = (parsed as { levels: unknown }).levels;
      if (typeof levels === "number" && Number.isInteger(levels) && levels > 0) {
        return levels;
      }
    }
  } catch {
    // Malformed config: keep the schema default.
  }
  return 4;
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
      attrs: details.snapshot.attrs,
    },
    grading: { levels },
  };
}

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

type TaskBody = { task: ReturnType<typeof serializeTask> | null };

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
 * Atomic task dispatch (M2 simplification: any authenticated tenant member
 * may claim tasks; role gating lives in the frontend menu).
 *
 * GET /api/projects/:id/tasks/next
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
    .select({ id: projects.id, gradingConfig: projects.gradingConfig })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
    .limit(1);
  if (owned.length === 0) {
    return c.json({ error: "not_found" }, 404);
  }
  const levels = parseLevels(owned[0].gradingConfig);

  return c.json(await claimTask(db, projectId, userId, levels));
});

export default app;
