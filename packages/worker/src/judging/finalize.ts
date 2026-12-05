import { and, eq, ne } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { unitOfWork } from "../db/unit-of-work";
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
 * caller that loses that race returns `{ goldLabelId: null,
 * alreadyFinalized: true }` without superseding or inserting anything. The
 * winner's supersede + insert still runs in one D1 batch.
 *
 * Two recovery layers protect the separate claim and label batch. After a
 * successful claim, any snapshot/label failure restores the pair's pre-claim
 * status (guarded by its current `finalized` status) and rethrows so the
 * caller can retry the whole finalization. If that rollback itself fails, a
 * later call that finds an already-finalized pair with no active gold label
 * treats it as an orphan and writes the missing label instead of returning.
 * Concurrent orphan repair is bounded by `gold_labels_active_key_unique`:
 * a conflicting writer fails and its retry observes the repaired label.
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
      status: pairs.status,
      projectId: evalRounds.projectId,
    })
    .from(pairs)
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(eq(pairs.id, pairId));
  const pair = rows[0];
  if (!pair) throw new Error("pair not found");

  // Claim pending/rating votes and arbitration submissions through the same
  // guard. Only the caller that changes a non-finalized row may perform the
  // initial finalization; an already-finalized orphan may be repaired below.
  const claim = await db
    .update(pairs)
    .set({ status: "finalized" })
    .where(and(eq(pairs.id, pairId), ne(pairs.status, "finalized")));
  const claimed = claim.meta.changes > 0;
  let activeLabelChecked = false;
  let previous: typeof goldLabels.$inferSelect | undefined;

  if (!claimed) {
    // The initial lookup and claim are separate reads, so preserve the
    // unknown-pair contract even if the row disappeared between them.
    const current = await db
      .select({ id: pairs.id })
      .from(pairs)
      .where(eq(pairs.id, pairId))
      .limit(1);
    if (!current[0]) throw new Error("pair not found");

    // This caller read a live pair but lost the atomic claim race. Preserve
    // the round-1 linearization contract: only the winner writes a label.
    if (pair.status !== "finalized") {
      return { goldLabelId: null, alreadyFinalized: true };
    }

    // The pair was already finalized when this call began. An active label
    // means normal idempotent replay; no label means an interrupted claim
    // left an orphan, which this call must repair.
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
    previous = existing[0];
    activeLabelChecked = true;
    if (previous) return { goldLabelId: null, alreadyFinalized: true };
  }

  try {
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

    if (!activeLabelChecked) {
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
      previous = existing[0];
    }

    const goldLabelId = crypto.randomUUID();
    const now = new Date();
    const version = previous ? previous.version + 1 : 1;

    const insertLabel = {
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
    };
    if (previous) {
      const previousId = previous.id;
      await unitOfWork(db, (tx) => [
        tx
          .update(goldLabels)
          .set({ active: 0, supersededBy: goldLabelId, updatedAt: now })
          .where(eq(goldLabels.id, previousId)),
        tx.insert(goldLabels).values(insertLabel),
      ]);
    } else {
      await unitOfWork(db, (tx) => [tx.insert(goldLabels).values(insertLabel)]);
    }
    return { goldLabelId, alreadyFinalized: false };
  } catch (error) {
    if (claimed) {
      try {
        // Only this caller owns the new claim. The status guard prevents a
        // rollback from overwriting another row state if that ever changes.
        await db
          .update(pairs)
          .set({ status: pair.status })
          .where(and(eq(pairs.id, pairId), eq(pairs.status, "finalized")));
      } catch (rollbackError) {
        // Preserve the original failure for queue retry. A later call can
        // still recover the orphaned finalized pair through the branch above.
        console.error(
          `finalizePair: failed to roll back pair ${pairId}`,
          rollbackError,
        );
      }
    }
    throw error;
  }
}
