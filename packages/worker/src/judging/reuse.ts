import { and, eq } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import {
  evalRounds,
  goldLabels,
  judgments,
  pairs,
  productSnapshots,
} from "../db/schema";

export interface ReuseReport {
  reused: number;
  invalidated: number;
  fresh: number;
}

// Mirrors rounds.ts: chunked writes keep every D1 batch well under the
// statement/variable caps regardless of round size.
const INSERT_CHUNK_SIZE = 9;

/**
 * Label reuse detection for a freshly-imported round (M3).
 *
 * For every eligible `status='pending'` pair in the round, looks up the
 * active gold label for (project_id, query_id, product_id) and classifies.
 * Pairs with `skip_reuse_detection=1` were explicitly rejudged by a PM and
 * stay pending across later imports into the same draft round:
 *
 * - no active label → `fresh`: the pair is left pending for normal judging;
 * - label with a non-null fingerprint equal to this round's snapshot
 *   fingerprint → `reused`: the pair is finalized in place (`reuse_flag=1`)
 *   and a `source='reused'` judgment records the label's grade with reason
 *   `复用自第 N 版标签` (N = the label's version). Reuse is a REFERENCE: no
 *   new gold label version is created and the active label is untouched;
 * - anything else (fingerprint mismatch, or a null label fingerprint from
 *   pre-M3 data — conservative by design) → `invalidated`: the pair is
 *   parked for the PM review queue with the label's grade/fingerprint
 *   staged on `prev_grade`/`prev_fingerprint`.
 *
 * Pairs already past `pending` (rating/arbitration/finalized/invalidated)
 * are skipped entirely, so re-running the detection is idempotent: reused
 * and invalidated pairs are never reprocessed, while still-pending fresh
 * pairs are simply re-counted.
 *
 * Writes run in chunked D1 batches; each reused pair's status flip and
 * judgment insert land in the same batch so a pair never reads as finalized
 * without its judgment.
 */
export async function detectReuse(
  db: DrizzleDb,
  roundId: string,
): Promise<ReuseReport> {
  const rounds = await db
    .select({ projectId: evalRounds.projectId })
    .from(evalRounds)
    .where(eq(evalRounds.id, roundId));
  const round = rounds[0];
  if (!round) throw new Error("round not found");

  const pendingPairs = await db
    .select({
      pairId: pairs.id,
      queryId: pairs.queryId,
      productId: pairs.productId,
      snapshotFingerprint: productSnapshots.fingerprint,
    })
    .from(pairs)
    .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
    .where(
      and(
        eq(pairs.roundId, roundId),
        eq(pairs.status, "pending"),
        eq(pairs.skipReuseDetection, 0),
      ),
    );

  const report: ReuseReport = { reused: 0, invalidated: 0, fresh: 0 };
  if (pendingPairs.length === 0) return report;

  // One active label per (project_id, query_id, product_id) is guaranteed
  // by the gold_labels_active_key_unique partial index.
  const activeLabels = await db
    .select({
      queryId: goldLabels.queryId,
      productId: goldLabels.productId,
      grade: goldLabels.grade,
      fingerprint: goldLabels.fingerprint,
      version: goldLabels.version,
    })
    .from(goldLabels)
    .where(
      and(eq(goldLabels.projectId, round.projectId), eq(goldLabels.active, 1)),
    );
  const labelByKey = new Map(
    activeLabels.map((l) => [`${l.queryId}|${l.productId}`, l]),
  );

  interface ReusedPair {
    pairId: string;
    grade: number;
    version: number;
  }
  interface InvalidatedPair {
    pairId: string;
    prevGrade: number;
    prevFingerprint: string | null;
  }
  const toReuse: ReusedPair[] = [];
  const toInvalidate: InvalidatedPair[] = [];

  for (const pair of pendingPairs) {
    const gold = labelByKey.get(`${pair.queryId}|${pair.productId}`);
    if (!gold) {
      report.fresh++;
      continue;
    }
    if (gold.fingerprint !== null && gold.fingerprint === pair.snapshotFingerprint) {
      toReuse.push({ pairId: pair.pairId, grade: gold.grade, version: gold.version });
      report.reused++;
    } else {
      toInvalidate.push({
        pairId: pair.pairId,
        prevGrade: gold.grade,
        prevFingerprint: gold.fingerprint,
      });
      report.invalidated++;
    }
  }

  for (let i = 0; i < toReuse.length; i += INSERT_CHUNK_SIZE) {
    const [first, ...rest] = toReuse
      .slice(i, i + INSERT_CHUNK_SIZE)
      .flatMap((r) => [
        db
          .update(pairs)
          .set({ status: "finalized", reuseFlag: 1 })
          .where(eq(pairs.id, r.pairId)),
        db.insert(judgments).values({
          id: crypto.randomUUID(),
          pairId: r.pairId,
          assignmentId: null,
          source: "reused",
          grade: r.grade,
          reason: `复用自第 ${r.version} 版标签`,
          judgeId: null,
        }),
      ]);
    await db.batch([first, ...rest]);
  }

  for (let i = 0; i < toInvalidate.length; i += INSERT_CHUNK_SIZE) {
    const [first, ...rest] = toInvalidate
      .slice(i, i + INSERT_CHUNK_SIZE)
      .map((r) =>
        db
          .update(pairs)
          .set({
            status: "invalidated",
            prevGrade: r.prevGrade,
            prevFingerprint: r.prevFingerprint,
          })
          .where(eq(pairs.id, r.pairId)),
      );
    await db.batch([first, ...rest]);
  }

  return report;
}
