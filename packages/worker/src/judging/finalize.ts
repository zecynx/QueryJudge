import { and, eq } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { evalRounds, goldLabels, pairs } from "../db/schema";

/**
 * Finalizes a pair: marks it `finalized` and writes the verdict to
 * `gold_labels` with optimistic versioning per (project_id, query_id,
 * product_id):
 *
 * - first write for the key → `version = 1`, `active = 1`;
 * - re-finalization → the previously active row is flipped to
 *   `active = 0` with `superseded_by` pointing at the new row, and the new
 *   row gets `version = old.version + 1`. The partial unique index
 *   `gold_labels_active_key_unique` guarantees at most one active label.
 *
 * All writes (supersede + insert + pair status) run in a single D1 batch so
 * the pair never reads as finalized without its gold label (or vice versa).
 * `gold_labels.updated_at` has no automatic refresh and is set explicitly.
 */
export async function finalizePair(
  db: DrizzleDb,
  pairId: string,
  grade: number,
  source: "human" | "arbitration",
): Promise<{ goldLabelId: string }> {
  // Pairs carry no project_id; resolve it through the owning round.
  const rows = await db
    .select({
      pairId: pairs.id,
      queryId: pairs.queryId,
      productId: pairs.productId,
      projectId: evalRounds.projectId,
    })
    .from(pairs)
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(eq(pairs.id, pairId));
  const pair = rows[0];
  if (!pair) throw new Error("pair not found");

  const existing = await db
    .select()
    .from(goldLabels)
    .where(
      and(
        eq(goldLabels.projectId, pair.projectId),
        eq(goldLabels.queryId, pair.queryId),
        eq(goldLabels.productId, pair.productId),
        eq(goldLabels.active, 1),
      ),
    );
  const previous = existing[0];

  const goldLabelId = crypto.randomUUID();
  const now = new Date();
  const version = previous ? previous.version + 1 : 1;

  const insertLabel = db.insert(goldLabels).values({
    id: goldLabelId,
    projectId: pair.projectId,
    queryId: pair.queryId,
    productId: pair.productId,
    grade,
    version,
    source,
    active: 1,
    updatedAt: now,
  });
  const markFinalized = db
    .update(pairs)
    .set({ status: "finalized" })
    .where(eq(pairs.id, pairId));

  if (previous) {
    await db.batch([
      db
        .update(goldLabels)
        .set({ active: 0, supersededBy: goldLabelId, updatedAt: now })
        .where(eq(goldLabels.id, previous.id)),
      insertLabel,
      markFinalized,
    ]);
  } else {
    await db.batch([insertLabel, markFinalized]);
  }
  return { goldLabelId };
}
