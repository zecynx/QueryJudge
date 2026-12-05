import { and, count, eq, inArray } from "drizzle-orm";
import type { DrizzleDb } from "../db/database";
import {
  arbitrations,
  assignments,
  llmCascadeRoutings,
  pairs,
} from "../db/schema";
import { parseQcConfig } from "./breaker";
import { listDispatchEligibleUserIds } from "./qualification";

/** Fisher–Yates shuffle; the sampling draw is deliberately not persisted. */
function shuffled<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// IN-list queries leave headroom for their other bind parameters. Assignment
// rows bind seven values each (the application-generated assigned_at is now
// sent on insert), so fourteen rows fit under D1's 100-variable cap.
const ID_CHUNK_SIZE = 90;
const ASSIGNMENT_INSERT_CHUNK_SIZE = 14;

async function chunkedByIds<Row>(
  ids: readonly string[],
  query: (chunk: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    rows.push(...(await query(ids.slice(i, i + ID_CHUNK_SIZE))));
  }
  return rows;
}

/** Pure form of the original per-pair choice. The caller preloads the same
 * eligible users, involvement and assigned-workload rows, then increments the
 * in-memory load after each pick so sequential least-loaded/id tie-breaking is
 * identical to the old read-after-insert loop. */
function pickResampleRater(
  dispatchEligible: readonly string[],
  involved: ReadonlySet<string>,
  load: Map<string, number>,
): string | null {
  const candidates = dispatchEligible.filter((id) => !involved.has(id));
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) => (load.get(a) ?? 0) - (load.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0),
  );
  return candidates[0];
}

/** Draws without replacement. With weightedSingleVote, routing-backed
 * single-vote pairs appear twice in the shuffled pool and other pairs once;
 * scanning past duplicate draws preserves the 2:1 weights without ever
 * assigning the same pair twice. The unweighted path is the original draw. */
async function drawPairs(
  db: DrizzleDb,
  roundId: string,
  candidateIds: readonly string[],
  drawCount: number,
  weightedSingleVote: boolean,
): Promise<string[]> {
  if (!weightedSingleVote || candidateIds.length === 0) {
    return shuffled(candidateIds).slice(0, drawCount);
  }
  const singleRows = await db
    .select({ pairId: llmCascadeRoutings.pairId })
    .from(llmCascadeRoutings)
    .where(
      and(
        eq(llmCascadeRoutings.roundId, roundId),
        eq(llmCascadeRoutings.decision, "finalize_single"),
      ),
    );
  const singleVote = new Set(singleRows.map((row) => row.pairId));
  const pool = candidateIds.flatMap((pairId) =>
    singleVote.has(pairId) ? [pairId, pairId] : [pairId],
  );
  const drawn: string[] = [];
  const seen = new Set<string>();
  for (const pairId of shuffled(pool)) {
    if (seen.has(pairId)) continue;
    seen.add(pairId);
    drawn.push(pairId);
    if (drawn.length === drawCount) break;
  }
  return drawn;
}

/** Shared manual/automatic resample core. The HTTP route retains ownership
 * and done-round checks; this function retains the original in-flight guard,
 * candidate filters, draw size, rater selection, and assignment semantics. */
export async function runResample(
  db: DrizzleDb,
  args: {
    tenantId: string;
    projectId: string;
    roundId: string;
    qcConfig: string;
    weightedSingleVote?: boolean;
  },
): Promise<{ sampled: number; skipped: number; alreadyInProgress: boolean }> {
  const { tenantId, projectId, roundId, qcConfig } = args;
  const inFlight = await db
    .select({ n: count() })
    .from(assignments)
    .innerJoin(pairs, eq(assignments.pairId, pairs.id))
    .where(
      and(
        eq(pairs.roundId, roundId),
        eq(assignments.kind, "resample"),
        eq(assignments.status, "assigned"),
      ),
    );
  if (inFlight[0].n > 0) {
    return { sampled: 0, skipped: 0, alreadyInProgress: true };
  }

  const candidates = await db
    .select({ id: pairs.id })
    .from(pairs)
    .where(
      and(
        eq(pairs.roundId, roundId),
        eq(pairs.reuseFlag, 0),
        eq(pairs.status, "finalized"),
      ),
    );

  const ratio = parseQcConfig(qcConfig).resampleRatio;
  const drawCount =
    candidates.length === 0
      ? 0
      : Math.min(candidates.length, Math.max(1, Math.round(candidates.length * ratio)));
  const drawn = await drawPairs(
    db,
    roundId,
    candidates.map((row) => row.id),
    drawCount,
    args.weightedSingleVote === true,
  );

  if (drawn.length === 0) {
    return { sampled: 0, skipped: 0, alreadyInProgress: false };
  }

  // One eligibility read and bounded bulk reads replace five per-pair queries.
  // These are shared by manual and automatic waves; only the draw weighting
  // differs, so rater choice, seq assignment and skip semantics stay unchanged.
  const [dispatchEligible, assignmentRows, arbitrationRows] = await Promise.all([
    listDispatchEligibleUserIds(db, tenantId, projectId),
    chunkedByIds(drawn, (chunk) =>
      db
        .select({ pairId: assignments.pairId, userId: assignments.userId })
        .from(assignments)
        .where(inArray(assignments.pairId, chunk)),
    ),
    chunkedByIds(drawn, (chunk) =>
      db
        .select({
          pairId: arbitrations.pairId,
          arbitratorId: arbitrations.arbitratorId,
        })
        .from(arbitrations)
        .where(inArray(arbitrations.pairId, chunk)),
    ),
  ]);
  const workloadRows = await chunkedByIds(dispatchEligible, (chunk) =>
    db
      .select({ userId: assignments.userId, n: count() })
      .from(assignments)
      .where(
        and(inArray(assignments.userId, chunk), eq(assignments.status, "assigned")),
      )
      .groupBy(assignments.userId),
  );

  const involvedByPair = new Map<string, Set<string>>();
  const assignmentCounts = new Map<string, number>();
  for (const row of assignmentRows) {
    // pairId is nullable in the schema (golden/exam rows), but this query is
    // scoped to drawn pair ids, so every row carries one.
    if (!row.pairId) continue;
    let involved = involvedByPair.get(row.pairId);
    if (!involved) {
      involved = new Set<string>();
      involvedByPair.set(row.pairId, involved);
    }
    involved.add(row.userId);
    assignmentCounts.set(row.pairId, (assignmentCounts.get(row.pairId) ?? 0) + 1);
  }
  for (const row of arbitrationRows) {
    let involved = involvedByPair.get(row.pairId);
    if (!involved) {
      involved = new Set<string>();
      involvedByPair.set(row.pairId, involved);
    }
    involved.add(row.arbitratorId);
  }
  const load = new Map(workloadRows.map((row) => [row.userId, row.n]));
  const planned: Array<typeof assignments.$inferInsert> = [];
  for (const pairId of drawn) {
    const userId = pickResampleRater(
      dispatchEligible,
      involvedByPair.get(pairId) ?? new Set<string>(),
      load,
    );
    if (!userId) continue;
    planned.push({
      id: crypto.randomUUID(),
      pairId,
      userId,
      kind: "resample",
      seq: (assignmentCounts.get(pairId) ?? 0) + 1,
      status: "assigned",
    });
    // The old next iteration observed this INSERT in its workload query.
    load.set(userId, (load.get(userId) ?? 0) + 1);
  }

  for (let i = 0; i < planned.length; i += ASSIGNMENT_INSERT_CHUNK_SIZE) {
    await db
      .insert(assignments)
      .values(planned.slice(i, i + ASSIGNMENT_INSERT_CHUNK_SIZE));
  }

  return {
    sampled: planned.length,
    skipped: drawn.length - planned.length,
    alreadyInProgress: false,
  };
}
