import { and, eq, inArray } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { evalRounds, pairs } from "../db/schema";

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
    await db
      .update(evalRounds)
      .set({ status: "done" })
      .where(
        and(eq(evalRounds.id, roundId), inArray(evalRounds.status, ["rating", "arbitrating"])),
      );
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
