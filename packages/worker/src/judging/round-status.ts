import { and, eq } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { evalRounds, pairs } from "../db/schema";

/**
 * Advances a round's lifecycle status to match its pairs. Shared by the
 * submission flow (M2) and the arbitration flow (Task 7), so round
 * transitions live in exactly one place.
 *
 * Current transitions:
 * - `rating` → `arbitrating`: no pair is left `pending`/`rating` and at
 *   least one pair needs arbitration. A round with no pairs (or only
 *   finalized ones) never transitions.
 *
 * Later milestones extend this function with the `done` transition once
 * arbitration outcomes are applied.
 */
export async function syncRoundStatus(db: DrizzleDb, roundId: string): Promise<void> {
  const rows = await db
    .select({ status: pairs.status })
    .from(pairs)
    .where(eq(pairs.roundId, roundId));

  const hasOpen = rows.some((r) => r.status === "pending" || r.status === "rating");
  const hasArbitration = rows.some((r) => r.status === "arbitration");
  if (hasOpen || !hasArbitration) return;

  await db
    .update(evalRounds)
    .set({ status: "arbitrating" })
    .where(and(eq(evalRounds.id, roundId), eq(evalRounds.status, "rating")));
}
