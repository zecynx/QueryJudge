import { and, eq, ne } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { evalRounds, goldLabels, pairs, productSnapshots } from "../db/schema";

/**
 * Finalizes a pair: marks it `finalized` and writes the verdict to
 * `gold_labels` with optimistic versioning per (project_id, query_id,
 * product_id):
 *
 * - first write for the key → `version = 1`, `active = 1`;
 * - a later pair for the same key → the previously active row is flipped to
 *   `active = 0` with `superseded_by` pointing at the new row, and the new
 *   row gets `version = old.version + 1`. The partial unique index
 *   `gold_labels_active_key_unique` guarantees at most one active label.
 *
 * The label also records the fingerprint of the pair's snapshot at
 * finalization time; reuse detection (M3) compares it against later
 * snapshots to decide reuse vs. invalidation.
 *
 * Finalization is claimed by one atomic pairs-row UPDATE before any label
 * read or write. Concurrent callers therefore have exactly one winner; a
 * loser returns `{ goldLabelId: null, alreadyFinalized: true }` without
 * superseding or inserting anything. The winner's supersede + insert still
 * runs in one D1 batch.
 *
 * The claim and label batch are deliberately separate: for the short window
 * between them, a reader can observe a finalized pair before its new label.
 * This is safe for current readers: resolveRoundGrades derives grades from
 * judgments (not gold_labels), while reuse detection treats a missing label
 * as fresh judging rather than risking reuse of a stale verdict.
 * `gold_labels.updated_at` has no automatic refresh and is set explicitly.
 */
export async function finalizePair(
  db: DrizzleDb,
  pairId: string,
  grade: number,
  source: "human" | "arbitration" | "human_llm" | "llm",
): Promise<
  | { goldLabelId: string; alreadyFinalized: false }
  | { goldLabelId: null; alreadyFinalized: true }
> {
  // Pairs carry no project_id; resolve it through the owning round. This
  // lookup preserves the unknown-pair error contract, but is not the
  // concurrency guard: the atomic claim below is the linearization point.
  const rows = await db
    .select({
      pairId: pairs.id,
      queryId: pairs.queryId,
      productId: pairs.productId,
      snapshotId: pairs.snapshotId,
      projectId: evalRounds.projectId,
    })
    .from(pairs)
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(eq(pairs.id, pairId));
  const pair = rows[0];
  if (!pair) throw new Error("pair not found");

  // Claim pending/rating votes and arbitration submissions through the same
  // guard. Only the caller that changes the row may write a gold label.
  const claim = await db
    .update(pairs)
    .set({ status: "finalized" })
    .where(and(eq(pairs.id, pairId), ne(pairs.status, "finalized")));
  if (claim.meta.changes === 0) {
    return { goldLabelId: null, alreadyFinalized: true };
  }

  // The snapshot is guaranteed to exist (pairs.snapshot_id is NOT NULL with
  // a FK enforced by import); a miss means data corruption, not a bad id.
  const snapshots = await db
    .select({ fingerprint: productSnapshots.fingerprint })
    .from(productSnapshots)
    .where(eq(productSnapshots.id, pair.snapshotId));
  const snapshot = snapshots[0];
  if (!snapshot) {
    throw new Error(`snapshot not found for pair ${pairId}`);
  }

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
    fingerprint: snapshot.fingerprint,
    version,
    source,
    active: 1,
    updatedAt: now,
  });
  if (previous) {
    await db.batch([
      db
        .update(goldLabels)
        .set({ active: 0, supersededBy: goldLabelId, updatedAt: now })
        .where(eq(goldLabels.id, previous.id)),
      insertLabel,
    ]);
  } else {
    await db.batch([insertLabel]);
  }
  return { goldLabelId, alreadyFinalized: false };
}
