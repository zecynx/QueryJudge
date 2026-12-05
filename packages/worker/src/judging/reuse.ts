import { and, eq, sql } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { unitOfWork } from "../db/unit-of-work";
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
    } else {
      toInvalidate.push({
        pairId: pair.pairId,
        prevGrade: gold.grade,
        prevFingerprint: gold.fingerprint,
      });
    }
  }

  for (let i = 0; i < toReuse.length; i += INSERT_CHUNK_SIZE) {
    const chunk = toReuse.slice(i, i + INSERT_CHUNK_SIZE);
    const results = await unitOfWork(db, (tx) =>
      chunk.flatMap((r) => [
        // Both statements run in one D1 batch. The conditional INSERT and the
        // guarded UPDATE observe the same pre-transition state, so only the
        // detection that wins status='pending' writes a reused judgment.
        // NOTE: drizzle emits the target column list in SCHEMA-definition
        // order (…, reason, confidence, judge_id, llm_config_id, created_at),
        // so the SELECT's third NULL fills the M9 confidence — NULL for
        // reused votes — and the second NULL fills the M7 llm_config_id.
        tx.insert(judgments).select(sql`
          SELECT ${crypto.randomUUID()}, id, NULL, 'reused', ${r.grade},
            ${`复用自第 ${r.version} 版标签`}, NULL, NULL, NULL, unixepoch()
          FROM "pairs"
          WHERE id = ${r.pairId} AND status = 'pending' AND skip_reuse_detection = 0
        `),
        tx
          .update(pairs)
          .set({ status: "finalized", reuseFlag: 1 })
          .where(
            and(
              eq(pairs.id, r.pairId),
              eq(pairs.status, "pending"),
              eq(pairs.skipReuseDetection, 0),
            ),
          ),
      ]),
    );
    for (let j = 0; j < chunk.length; j++) {
      report.reused += results[j * 2 + 1].changes;
    }
  }

  for (let i = 0; i < toInvalidate.length; i += INSERT_CHUNK_SIZE) {
    const chunk = toInvalidate.slice(i, i + INSERT_CHUNK_SIZE);
    const results = await unitOfWork(db, (tx) =>
      chunk.map((r) =>
        tx
          .update(pairs)
          .set({
            status: "invalidated",
            prevGrade: r.prevGrade,
            prevFingerprint: r.prevFingerprint,
          })
          .where(
            and(
              eq(pairs.id, r.pairId),
              eq(pairs.status, "pending"),
              eq(pairs.skipReuseDetection, 0),
            ),
          ),
      ),
    );
    report.invalidated += results.reduce(
      (sum, result) => sum + result.changes,
      0,
    );
  }

  return report;
}
