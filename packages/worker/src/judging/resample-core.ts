import { and, count, eq, inArray } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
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

/**
 * Picks the rater for one sampled pair: a user qualified in the project
 * who appears in NONE of the pair's assignments (initial or earlier
 * resample) and NOT among its arbitrators — nobody re-grades a pair they
 * touched. Among the eligible, the one with the fewest currently assigned
 * tasks wins (ties: user id, for determinism). Null when nobody is
 * eligible — the pair is then skipped.
 */
async function pickResampleRater(
  db: DrizzleDb,
  tenantId: string,
  projectId: string,
  pairId: string,
): Promise<string | null> {
  const involved = new Set<string>();
  const assignmentRows = await db
    .select({ userId: assignments.userId })
    .from(assignments)
    .where(eq(assignments.pairId, pairId));
  for (const row of assignmentRows) {
    involved.add(row.userId);
  }
  const arbitrationRows = await db
    .select({ arbitratorId: arbitrations.arbitratorId })
    .from(arbitrations)
    .where(eq(arbitrations.pairId, pairId));
  for (const row of arbitrationRows) {
    involved.add(row.arbitratorId);
  }

  const dispatchEligible = await listDispatchEligibleUserIds(db, tenantId, projectId);
  const candidates = dispatchEligible.filter((id) => !involved.has(id));
  if (candidates.length === 0) {
    return null;
  }

  const workload = await db
    .select({ userId: assignments.userId, n: count() })
    .from(assignments)
    .where(
      and(inArray(assignments.userId, candidates), eq(assignments.status, "assigned")),
    )
    .groupBy(assignments.userId);
  const load = new Map(workload.map((r) => [r.userId, r.n]));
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

  let sampled = 0;
  let skipped = 0;
  for (const pairId of drawn) {
    const userId = await pickResampleRater(db, tenantId, projectId, pairId);
    if (!userId) {
      skipped++;
      continue;
    }
    const existing = await db
      .select({ n: count() })
      .from(assignments)
      .where(eq(assignments.pairId, pairId));
    await db.insert(assignments).values({
      id: crypto.randomUUID(),
      pairId,
      userId,
      kind: "resample",
      seq: existing[0].n + 1,
      status: "assigned",
    });
    sampled++;
  }

  return { sampled, skipped, alreadyInProgress: false };
}
