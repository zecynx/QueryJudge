import type {
  MetricsOptions,
  RoundMetrics,
  RoundStatus,
} from "@queryjudge/api-client";
import { RuntimeError, UsageError } from "./errors.js";
import { PRE_2_5_HINT } from "./format.js";

/** Version tag written to and expected from baseline snapshots. */
export const BASELINE_FORMAT = "queryjudge.baseline/v1";
/** Version tag emitted in comparison reports. */
export const COMPARISON_FORMAT = "queryjudge.comparison/v1";
/** Floating-point tolerance used at every regression boundary. */
export const EPSILON = 1e-9;
/** Default tolerated overall NDCG drop. */
export const DEFAULT_MAX_DROP = 0.02;

/** A metrics report reduced to the values the comparator needs. */
export interface MetricSet {
  k: number;
  overall: number | null;
  perQuery: Map<string, { queryText: string; ndcgAtK: number }>;
}

/** A committed `queryjudge.baseline/v1` snapshot. */
export interface BaselineSnapshot {
  format: typeof BASELINE_FORMAT;
  created_at: string;
  project_id: string;
  round_id: string;
  round_name: string;
  round_status: RoundStatus;
  k: number;
  gain: string;
  weight: string;
  relevance_threshold: number;
  overall_ndcg_at_k: number | null;
  per_query: { query_id: string; query_text: string; ndcg_at_k: number }[];
}

/** Regression thresholds supplied by the caller. */
export interface CompareThresholds {
  maxDrop: number;
  maxQueryDrop: number | null;
}

/**
 * Enforces the shared `compare`/`baseline save` precondition that a round is
 * fully judged. Anything else cannot produce comparable metrics yet.
 */
export function assertRoundDone(round: {
  id: string;
  status: RoundStatus;
}): void {
  if (round.status !== "done") {
    throw new UsageError(
      `轮次 ${round.id} 处于 ${round.status}，指标尚不可比较，请先运行: qj round wait ${round.id}`,
    );
  }
}

/** Stable machine-readable result of a comparison. */
export interface Comparison {
  format: typeof COMPARISON_FORMAT;
  k: number;
  baseline: {
    source: "round" | "file";
    round_id: string;
    overall_ndcg_at_k: number | null;
  };
  current: { round_id: string; overall_ndcg_at_k: number | null };
  overall_delta: number | null;
  thresholds: { max_drop: number; max_query_drop: number | null };
  regressions: {
    query_id: string;
    query_text: string;
    baseline: number;
    current: number;
    delta: number;
  }[];
  shared_queries: number;
  per_query_included: boolean;
  pass: boolean;
}

/**
 * Identity fields the pure comparator cannot derive from a {@link MetricSet}.
 * Commands supply them; direct callers may omit them and get stable defaults.
 */
export interface CompareMetadata {
  baselineRoundId?: string;
  currentRoundId?: string;
  baselineSource?: "round" | "file";
  perQueryIncluded?: boolean;
}

/**
 * Compares two metric sets.
 *
 * A drop is only a regression when it reaches `-threshold - EPSILON`; the
 * exact threshold and any delta within the epsilon tolerance pass. The epsilon
 * makes floating-point arithmetic at the boundary deterministic. A query
 * present on only one side is treated as missing, not as a regression.
 */
export function compareMetricSets(
  baseline: MetricSet,
  current: MetricSet,
  thresholds: CompareThresholds,
  metadata: CompareMetadata = {},
): Comparison {
  const overallDelta =
    baseline.overall === null || current.overall === null
      ? null
      : current.overall - baseline.overall;

  const regressions: Comparison["regressions"] = [];
  let sharedQueries = 0;
  for (const [queryId, base] of baseline.perQuery) {
    const curr = current.perQuery.get(queryId);
    if (curr === undefined) {
      continue;
    }
    sharedQueries += 1;
    if (thresholds.maxQueryDrop === null) {
      continue;
    }
    const delta = curr.ndcgAtK - base.ndcgAtK;
    if (delta <= -thresholds.maxQueryDrop - EPSILON) {
      regressions.push({
        query_id: queryId,
        query_text: base.queryText,
        baseline: base.ndcgAtK,
        current: curr.ndcgAtK,
        delta,
      });
    }
  }

  const overallPass =
    overallDelta !== null && !(overallDelta <= -thresholds.maxDrop - EPSILON);

  return {
    format: COMPARISON_FORMAT,
    k: baseline.k,
    baseline: {
      source: metadata.baselineSource ?? "round",
      round_id: metadata.baselineRoundId ?? "",
      overall_ndcg_at_k: baseline.overall,
    },
    current: {
      round_id: metadata.currentRoundId ?? "",
      overall_ndcg_at_k: current.overall,
    },
    overall_delta: overallDelta,
    thresholds: {
      max_drop: thresholds.maxDrop,
      max_query_drop: thresholds.maxQueryDrop,
    },
    regressions,
    shared_queries: sharedQueries,
    per_query_included:
      metadata.perQueryIncluded ??
      (baseline.perQuery.size > 0 || current.perQuery.size > 0),
    pass: overallPass && regressions.length === 0,
  };
}

/**
 * Builds the `rounds.metrics` options for a comparison/snapshot request.
 * `per_query` is only sent when per-query data is actually required.
 */
export function buildMetricsOptions(
  k: number,
  includePerQuery: boolean,
  settings: {
    gain?: string;
    weight?: string;
    relevanceThreshold?: number;
  } = {},
): MetricsOptions {
  const options: MetricsOptions = { k: [k] };
  if (includePerQuery) {
    options.perQuery = true;
  }
  if (settings.gain !== undefined) {
    options.gain = settings.gain as "exp" | "linear";
  }
  if (settings.weight !== undefined) {
    options.weight = settings.weight as "frequency" | "none";
  }
  if (settings.relevanceThreshold !== undefined) {
    options.relevanceThreshold = settings.relevanceThreshold;
  }
  return options;
}

/**
 * Reduces a metrics response to a metric set at one cut-off.
 *
 * A missing `per_query` (or a missing cut-off column) means the server ignored
 * the request parameter, which is a runtime error rather than a silent fallback.
 */
export function metricSetFromMetrics(
  metrics: RoundMetrics,
  k: number,
  includePerQuery: boolean,
): MetricSet {
  const key = String(k);
  if (!(key in metrics.overall.ndcg)) {
    throw new RuntimeError(
      `metrics 响应缺少 k=${key} 的总体 NDCG；${PRE_2_5_HINT}`,
    );
  }

  const perQuery = new Map<
    string,
    { queryText: string; ndcgAtK: number }
  >();
  if (includePerQuery) {
    if (metrics.per_query === undefined) {
      throw new RuntimeError(`metrics 响应缺少 per_query；${PRE_2_5_HINT}`);
    }
    for (const row of metrics.per_query) {
      const ndcg = row.ndcg[key];
      if (ndcg === undefined) {
        throw new RuntimeError(
          `per-query ${row.query_id} 缺少 k=${key} 的 NDCG；${PRE_2_5_HINT}`,
        );
      }
      perQuery.set(row.query_id, {
        queryText: row.query_text,
        ndcgAtK: ndcg,
      });
    }
  }

  return {
    k,
    overall: metrics.overall.ndcg[key] ?? null,
    perQuery,
  };
}

/** Builds a metric set from a validated snapshot. */
export function metricSetFromSnapshot(snapshot: BaselineSnapshot): MetricSet {
  return {
    k: snapshot.k,
    overall: snapshot.overall_ndcg_at_k,
    perQuery: new Map(
      snapshot.per_query.map((row) => [
        row.query_id,
        { queryText: row.query_text, ndcgAtK: row.ndcg_at_k },
      ]),
    ),
  };
}

const ROUND_STATUSES = new Set<RoundStatus>([
  "collecting",
  "draft",
  "rating",
  "arbitrating",
  "done",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(
  value: Record<string, unknown>,
  name: string,
): unknown {
  if (!(name in value) || value[name] === undefined) {
    throw new UsageError(`快照缺少字段: ${name}`);
  }
  return value[name];
}

function requireString(
  value: Record<string, unknown>,
  name: string,
): string {
  const raw = field(value, name);
  if (typeof raw !== "string") {
    throw new UsageError(`快照字段 ${name} 无效: 期望字符串。`);
  }
  return raw;
}

function requireFiniteNumber(
  value: Record<string, unknown>,
  name: string,
): number {
  const raw = field(value, name);
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new UsageError(`快照字段 ${name} 无效: 期望数字。`);
  }
  return raw;
}

/** Parses and validates a `queryjudge.baseline/v1` snapshot. */
export function parseBaselineSnapshot(value: unknown): BaselineSnapshot {
  if (!isRecord(value)) {
    throw new UsageError("快照格式无效: 期望一个 JSON 对象。");
  }
  if (value.format !== BASELINE_FORMAT) {
    throw new UsageError(
      `快照格式不受支持: ${String(value.format)}（期望 ${BASELINE_FORMAT}）。`,
    );
  }

  const roundStatus = requireString(value, "round_status");
  if (!ROUND_STATUSES.has(roundStatus as RoundStatus)) {
    throw new UsageError(`快照字段 round_status 无效: ${roundStatus}。`);
  }

  const k = requireFiniteNumber(value, "k");
  if (!Number.isInteger(k) || k <= 0) {
    throw new UsageError("快照字段 k 无效: 期望正整数。");
  }

  const overallRaw = field(value, "overall_ndcg_at_k");
  if (
    overallRaw !== null &&
    (typeof overallRaw !== "number" || !Number.isFinite(overallRaw))
  ) {
    throw new UsageError(
      "快照字段 overall_ndcg_at_k 无效: 期望数字或 null。",
    );
  }

  const perQueryRaw = field(value, "per_query");
  if (!Array.isArray(perQueryRaw)) {
    throw new UsageError("快照字段 per_query 无效: 期望数组。");
  }
  const perQuery = perQueryRaw.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new UsageError(`快照字段 per_query[${index}] 无效: 期望对象。`);
    }
    const queryId = requireString(entry, "query_id");
    const queryText = requireString(entry, "query_text");
    const ndcg = requireFiniteNumber(entry, "ndcg_at_k");
    return { query_id: queryId, query_text: queryText, ndcg_at_k: ndcg };
  });

  return {
    format: BASELINE_FORMAT,
    created_at: requireString(value, "created_at"),
    project_id: requireString(value, "project_id"),
    round_id: requireString(value, "round_id"),
    round_name: requireString(value, "round_name"),
    round_status: roundStatus as RoundStatus,
    k,
    gain: requireString(value, "gain"),
    weight: requireString(value, "weight"),
    relevance_threshold: requireFiniteNumber(value, "relevance_threshold"),
    overall_ndcg_at_k: overallRaw,
    per_query: perQuery,
  };
}
