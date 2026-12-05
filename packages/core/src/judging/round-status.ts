import { and, count, eq, inArray } from "drizzle-orm";
import type { DrizzleDb } from "../db/database";
import { assignments, evalRounds, pairs, projects } from "../db/schema";
import { parseRoundJudging } from "../llm/enqueue";
import { runResample } from "./resample-core";

/** Automatic QC is best-effort: it runs only after this call's done UPDATE
 * actually changed the round, and any historical resample assignment (even a
 * submitted/expired one) permanently suppresses later automatic waves. */
async function autoResampleCascade(db: DrizzleDb, roundId: string): Promise<void> {
  try {
    const rows = await db
      .select({
        projectId: evalRounds.projectId,
        config: evalRounds.config,
        tenantId: projects.tenantId,
        qcConfig: projects.qcConfig,
      })
      .from(evalRounds)
      .innerJoin(projects, eq(evalRounds.projectId, projects.id))
      .where(eq(evalRounds.id, roundId))
      .limit(1);
    const round = rows[0];
    if (!round || parseRoundJudging(round.config).mode !== "llm_cascade") return;

    const historical = await db
      .select({ n: count() })
      .from(assignments)
      .innerJoin(pairs, eq(assignments.pairId, pairs.id))
      .where(and(eq(pairs.roundId, roundId), eq(assignments.kind, "resample")));
    if (historical[0].n > 0) return;

    await runResample(db, {
      tenantId: round.tenantId,
      projectId: round.projectId,
      roundId,
      qcConfig: round.qcConfig,
      weightedSingleVote: true,
    });
  } catch (error) {
    console.error(`automatic cascade resample failed (round=${roundId}):`, error);
  }
}

/**
 * Advances a round's lifecycle status to match its pairs. Shared by the
 * submission flow (M2), the arbitration flow (Task 7), and the resample
 * flow (M4), so round transitions live in exactly one place.
 *
 * Current transitions:
 * - `rating`/`arbitrating` → `done`: every pair of the round is `finalized`
 *   (a round with no pairs never completes this way).
 * - `rating` → `arbitrating`: no pair is left `pending`/`rating` and at
 *   least one pair needs arbitration.
 * - `done` → `arbitrating` (M4): a resample overturn sends a finalized
 *   pair back to `arbitration`, reopening the completed round; the final
 *   arbitration verdict completes it again via the first transition.
 */
export async function syncRoundStatus(db: DrizzleDb, roundId: string): Promise<void> {
  const rows = await db
    .select({ status: pairs.status })
    .from(pairs)
    .where(eq(pairs.roundId, roundId));

  const allFinalized = rows.length > 0 && rows.every((r) => r.status === "finalized");
  if (allFinalized) {
    const updated = await db
      .update(evalRounds)
      .set({ status: "done" })
      .where(
        and(eq(evalRounds.id, roundId), inArray(evalRounds.status, ["rating", "arbitrating"])),
      )
      .returning({ id: evalRounds.id });
    if (updated.length > 0) {
      await autoResampleCascade(db, roundId);
    }
    return;
  }

  const hasOpen = rows.some((r) => r.status === "pending" || r.status === "rating");
  const hasArbitration = rows.some((r) => r.status === "arbitration");
  if (hasOpen || !hasArbitration) return;

  await db
    .update(evalRounds)
    .set({ status: "arbitrating" })
    .where(and(eq(evalRounds.id, roundId), inArray(evalRounds.status, ["rating", "done"])));
}
