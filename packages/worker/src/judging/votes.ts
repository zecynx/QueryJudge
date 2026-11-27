import { and, asc, eq, inArray } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { judgments, pairs } from "../db/schema";
import { finalizePair } from "./finalize";

export type PairVoteResolution = "waiting" | "agreed" | "to_arbitration";

/**
 * Resolves the two ballots that decide a pair. Human and LLM judgments are
 * votes; arbitration, reuse, and resample records are not.
 *
 * Resolved pairs return their existing resolution so a late submission
 * preserves the submit response contract. Finalized pairs with agreeing votes
 * still pass through idempotent finalization: if an interrupted claim left no
 * active gold label, finalizePair repairs it; otherwise nothing is written.
 * Other non-rating pairs remain waiting; replaying cannot arbitrate them again.
 */
export async function resolvePairVotes(
  db: DrizzleDb,
  pairId: string,
): Promise<PairVoteResolution> {
  const pairRows = await db
    .select({ status: pairs.status })
    .from(pairs)
    .where(eq(pairs.id, pairId))
    .limit(1);
  const pair = pairRows[0];
  if (!pair) return "waiting";
  const wasFinalized = pair.status === "finalized";
  if (pair.status === "arbitration") return "to_arbitration";
  if (!wasFinalized && pair.status !== "pending" && pair.status !== "rating") {
    return "waiting";
  }

  const votes = await db
    .select({ grade: judgments.grade, source: judgments.source })
    .from(judgments)
    .where(
      and(eq(judgments.pairId, pairId), inArray(judgments.source, ["human", "llm"])),
    )
    // Normal flow produces exactly two votes. If defensive history contains
    // extras, only the first two participate; the id breaks same-second ties.
    .orderBy(asc(judgments.createdAt), asc(judgments.id))
    .limit(2);

  if (votes.length < 2) {
    if (wasFinalized) return "agreed";
    if (pair.status === "pending") {
      await db
        .update(pairs)
        .set({ status: "rating" })
        .where(and(eq(pairs.id, pairId), eq(pairs.status, "pending")));
    }
    return "waiting";
  }

  const [first, second] = votes;
  if (first.grade === second.grade) {
    const source =
      first.source === "human" && second.source === "human"
        ? "human"
        : first.source === "llm" && second.source === "llm"
          ? "llm"
          : "human_llm";
    await finalizePair(db, pairId, first.grade, source);
    return "agreed";
  }

  // A finalized pair can have disagreeing votes when arbitration supplied
  // the terminal grade. Its established resolution remains unchanged.
  if (wasFinalized) return "agreed";

  await db
    .update(pairs)
    .set({ status: "arbitration" })
    .where(and(eq(pairs.id, pairId), inArray(pairs.status, ["pending", "rating"])));
  return "to_arbitration";
}
