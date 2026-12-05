import { and, eq, ne } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { judgments, pairs } from "@queryjudge/core/db/schema";

/**
 * Round-level relevance metrics (M5).
 *
 * Two layers:
 *
 * - `resolveRoundGrades` reads a round's finalized pairs and resolves each
 *   pair's final grade from its judgments by priority
 *   arbitration (latest by created_at, id tiebreak) > reused > human/llm
 *   votes (source='resample' is audit-only and never participates). The
 *   pair's source bucket is derived from its vote composition: arbitration,
 *   reused, human_agreed (human votes only), human_llm (human + llm), llm
 *   (llm votes only).
 * - Pure functions (`dcg`/`ndcg`/`precisionAtK`/`mrrAtK`/`computeMetrics`)
 *   turn those grades into NDCG@k / Precision@k / MRR@k per query and
 *   weighted aggregates overall and per category/queryType bucket.
 *
 * Conventions (locked by hand-computed fixtures in test/metrics.test.ts):
 * - ranks are 1-based; DCG@k = Σ_{rank≤k} gain(grade)/log2(rank+1);
 * - gain is 2^grade−1 ('exp') or grade ('linear');
 * - IDCG re-sorts the same pair set (rank ≤ k) by grade desc; IDCG=0 → ndcg=0;
 * - Precision@k denominator is min(k, pair count) — no truncation penalty;
 * - weight is query.frequency ?? 1 ('frequency') or 1 ('none'); a k with no
 *   contributing query aggregates to null.
 */

export type GainMode = "exp" | "linear";
export type WeightMode = "frequency" | "none";

export interface MetricOptions {
  ks: number[];
  gain: GainMode;
  weight: WeightMode;
  relevanceThreshold: number;
}

export interface PairGrade {
  pairId: string;
  queryId: string;
  rank: number;
  grade: number;
  source: "human_agreed" | "arbitration" | "reused" | "human_llm" | "llm";
}

export interface QueryMeta {
  text: string;
  category: string | null;
  queryType: string | null;
  frequency: number | null;
}

export interface QueryMetric {
  queryId: string;
  queryText: string;
  category: string | null;
  queryType: string | null;
  weight: number;
  gradedPairs: number;
  ndcg: Record<number, number>;
  precision: Record<number, number>;
  mrr: Record<number, number>;
}

export interface MetricBucket {
  queries: number;
  ndcg: Record<number, number | null>;
}

export interface RoundMetrics {
  perQuery: QueryMetric[];
  overall: {
    ndcg: Record<number, number | null>;
    precision: Record<number, number | null>;
    mrr: Record<number, number | null>;
  };
  byCategory: Record<string, MetricBucket>;
  byQueryType: Record<string, MetricBucket>;
}

/** Gain of a grade under the given mode: 2^grade−1 or grade. */
export function gainValue(grade: number, mode: GainMode): number {
  return mode === "exp" ? 2 ** grade - 1 : grade;
}

/**
 * DCG over grades in rank order (`grades[i]` is the grade at rank i+1).
 * Pass a pre-sliced array for DCG@k.
 */
export function dcg(grades: number[], mode: GainMode): number {
  let sum = 0;
  for (let i = 0; i < grades.length; i++) {
    sum += gainValue(grades[i] ?? 0, mode) / Math.log2(i + 2);
  }
  return sum;
}

/** NDCG@k for one query; `rankedGrades` sorted by rank asc. IDCG=0 → 0. */
export function ndcg(
  rankedGrades: number[],
  k: number,
  mode: GainMode,
): number {
  const slice = rankedGrades.slice(0, k);
  const ideal = [...slice].sort((a, b) => b - a);
  const idcg = dcg(ideal, mode);
  if (idcg === 0) return 0;
  return dcg(slice, mode) / idcg;
}

/**
 * Precision@k: share of pairs at rank ≤ k with grade ≥ threshold.
 * Denominator min(k, pair count) — short lists are not penalized.
 */
export function precisionAtK(
  rankedGrades: number[],
  k: number,
  threshold: number,
): number {
  const denominator = Math.min(k, rankedGrades.length);
  if (denominator === 0) return 0;
  let relevant = 0;
  for (const g of rankedGrades.slice(0, k)) {
    if (g >= threshold) relevant++;
  }
  return relevant / denominator;
}

/** MRR@k: reciprocal rank of the first grade ≥ threshold within rank ≤ k. */
export function mrrAtK(
  rankedGrades: number[],
  k: number,
  threshold: number,
): number {
  const slice = rankedGrades.slice(0, k);
  for (let i = 0; i < slice.length; i++) {
    if ((slice[i] ?? 0) >= threshold) return 1 / (i + 1);
  }
  return 0;
}

export interface JudgmentRow {
  id: string;
  // 'llm' (M7) votes participate in grade resolution alongside 'human'
  // votes; 'resample' is filtered out by the query below.
  source: "human" | "arbitration" | "reused" | "resample" | "llm";
  grade: number;
  createdAt: Date;
}

/** Latest-first ordering: created_at desc, id desc as deterministic tiebreak. */
function byRecency(a: JudgmentRow, b: JudgmentRow): number {
  const t = b.createdAt.getTime() - a.createdAt.getTime();
  return t !== 0 ? t : b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
}

export interface PairFinalResolution {
  grade: number;
  source: PairGrade["source"];
}

/**
 * Resolves one pair's final grade from its judgments by priority
 * arbitration (latest by created_at, id tiebreak) > reused > human/llm
 * votes (source='resample' is audit-only and never participates — the
 * filters below match nothing for it). Returns null when no participating
 * judgment exists. Shared by resolveRoundGrades and the M8 performance
 * report (LLM final_agreement_rate) so both derive the final grade through
 * this exact same code path — never a second implementation.
 */
export function resolvePairFinal(
  judgmentRows: JudgmentRow[],
): PairFinalResolution | null {
  const arbitration = judgmentRows
    .filter((j) => j.source === "arbitration")
    .sort(byRecency)[0];
  const reused = judgmentRows
    .filter((j) => j.source === "reused")
    .sort(byRecency)[0];
  const votes = judgmentRows
    .filter((j) => j.source === "human" || j.source === "llm")
    .sort(byRecency);
  const final = arbitration ?? reused ?? votes[0];
  if (!final) return null;
  const hasHuman = votes.some((j) => j.source === "human");
  const hasLlm = votes.some((j) => j.source === "llm");
  return {
    grade: final.grade,
    source: arbitration
      ? "arbitration"
      : reused
        ? "reused"
        : hasHuman && hasLlm
          ? "human_llm"
          : hasLlm
            ? "llm"
            : "human_agreed",
  };
}

/**
 * Resolves the final grade of every finalized pair in a round. Priority per
 * pair: latest arbitration judgment > reused > human/llm votes (dual-rating
 * agreement yields equal grades, so any one wins). Resample judgments are
 * audit-only; pairs left with no participating judgment are skipped.
 *
 * The source bucket reflects the finalized pair's vote composition:
 * arbitration > reused when either record exists, then human_llm (human +
 * llm votes), llm (llm votes only), human_agreed (human votes only).
 */
export async function resolveRoundGrades(
  db: DrizzleDb,
  roundId: string,
): Promise<PairGrade[]> {
  const rows = await db
    .select({
      pairId: pairs.id,
      queryId: pairs.queryId,
      rank: pairs.rank,
      judgmentId: judgments.id,
      source: judgments.source,
      grade: judgments.grade,
      createdAt: judgments.createdAt,
    })
    .from(pairs)
    .innerJoin(
      judgments,
      and(eq(judgments.pairId, pairs.id), ne(judgments.source, "resample")),
    )
    .where(and(eq(pairs.roundId, roundId), eq(pairs.status, "finalized")));

  const byPair = new Map<
    string,
    { queryId: string; rank: number; judgments: JudgmentRow[] }
  >();
  for (const row of rows) {
    let entry = byPair.get(row.pairId);
    if (!entry) {
      entry = { queryId: row.queryId, rank: row.rank, judgments: [] };
      byPair.set(row.pairId, entry);
    }
    entry.judgments.push({
      id: row.judgmentId,
      source: row.source,
      grade: row.grade,
      createdAt: row.createdAt,
    });
  }

  const grades: PairGrade[] = [];
  for (const [pairId, entry] of byPair) {
    const final = resolvePairFinal(entry.judgments);
    if (!final) continue;
    grades.push({
      pairId,
      queryId: entry.queryId,
      rank: entry.rank,
      grade: final.grade,
      source: final.source,
    });
  }

  grades.sort((a, b) =>
    a.queryId === b.queryId
      ? a.rank - b.rank
      : a.queryId < b.queryId
        ? -1
        : 1,
  );
  return grades;
}

function weightOf(meta: QueryMeta, mode: WeightMode): number {
  return mode === "frequency" ? (meta.frequency ?? 1) : 1;
}

/** Weighted arithmetic mean over per-query values; null when empty. */
function weightedMean(
  entries: { weight: number; value: number }[],
): number | null {
  let sum = 0;
  let weights = 0;
  for (const e of entries) {
    sum += e.weight * e.value;
    weights += e.weight;
  }
  return weights === 0 ? null : sum / weights;
}

/**
 * Aggregates pair grades into per-query metrics and weighted rollups.
 * Queries are bucketed by category/queryType only when non-null — no
 * "(none)" bucket is created.
 */
export function computeMetrics(
  grades: PairGrade[],
  queryMeta: Map<string, QueryMeta>,
  opts: MetricOptions,
): RoundMetrics {
  const byQuery = new Map<string, PairGrade[]>();
  for (const g of grades) {
    const list = byQuery.get(g.queryId);
    if (list) list.push(g);
    else byQuery.set(g.queryId, [g]);
  }

  const perQuery: QueryMetric[] = [];
  for (const [queryId, pairsList] of byQuery) {
    const meta = queryMeta.get(queryId) ?? {
      text: "",
      category: null,
      queryType: null,
      frequency: null,
    };
    const rankedGrades = pairsList
      .sort((a, b) => a.rank - b.rank)
      .map((p) => p.grade);
    const ndcgByK: Record<number, number> = {};
    const precisionByK: Record<number, number> = {};
    const mrrByK: Record<number, number> = {};
    for (const k of opts.ks) {
      ndcgByK[k] = ndcg(rankedGrades, k, opts.gain);
      precisionByK[k] = precisionAtK(
        rankedGrades,
        k,
        opts.relevanceThreshold,
      );
      mrrByK[k] = mrrAtK(rankedGrades, k, opts.relevanceThreshold);
    }
    perQuery.push({
      queryId,
      queryText: meta.text,
      category: meta.category,
      queryType: meta.queryType,
      weight: weightOf(meta, opts.weight),
      gradedPairs: pairsList.length,
      ndcg: ndcgByK,
      precision: precisionByK,
      mrr: mrrByK,
    });
  }
  perQuery.sort((a, b) => (a.queryId < b.queryId ? -1 : 1));

  const overall: RoundMetrics["overall"] = { ndcg: {}, precision: {}, mrr: {} };
  for (const k of opts.ks) {
    overall.ndcg[k] = weightedMean(
      perQuery.map((q) => ({ weight: q.weight, value: q.ndcg[k] ?? 0 })),
    );
    overall.precision[k] = weightedMean(
      perQuery.map((q) => ({ weight: q.weight, value: q.precision[k] ?? 0 })),
    );
    overall.mrr[k] = weightedMean(
      perQuery.map((q) => ({ weight: q.weight, value: q.mrr[k] ?? 0 })),
    );
  }

  const bucket = (
    keyOf: (q: QueryMetric) => string | null,
  ): Record<string, MetricBucket> => {
    const buckets: Record<string, MetricBucket> = {};
    const members = new Map<string, QueryMetric[]>();
    for (const q of perQuery) {
      const key = keyOf(q);
      if (key === null) continue;
      const list = members.get(key);
      if (list) list.push(q);
      else members.set(key, [q]);
    }
    for (const [key, list] of members) {
      const ndcgByK: Record<number, number | null> = {};
      for (const k of opts.ks) {
        ndcgByK[k] = weightedMean(
          list.map((q) => ({ weight: q.weight, value: q.ndcg[k] ?? 0 })),
        );
      }
      buckets[key] = { queries: list.length, ndcg: ndcgByK };
    }
    return buckets;
  };

  return {
    perQuery,
    overall,
    byCategory: bucket((q) => q.category),
    byQueryType: bucket((q) => q.queryType),
  };
}
