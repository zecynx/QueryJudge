import { readFileSync } from "node:fs";
import type { QueryJudgeClient, Round } from "@queryjudge/api-client";
import type { CompareFlags } from "../args.js";
import {
  DEFAULT_MAX_DROP,
  assertRoundDone,
  buildMetricsOptions,
  compareMetricSets,
  metricSetFromMetrics,
  metricSetFromSnapshot,
  parseBaselineSnapshot,
  type BaselineSnapshot,
  type Comparison,
  type CompareThresholds,
  type MetricSet,
} from "../compare.js";
import {
  EXIT_OK,
  EXIT_REGRESSION,
  RuntimeError,
  UsageError,
} from "../errors.js";
import { formatJson } from "../format.js";
import { resolveTarget } from "./export.js";

/** Inputs for `qj compare`. */
export interface CompareCommandOptions {
  /** API client; tests inject a fake, production resolves config and builds one. */
  client: QueryJudgeClient;
  flags: CompareFlags;
  json: boolean;
  /** Base directory for relative `--baseline` paths. */
  cwd: string;
  stdout: (text: string) => void;
}

const DEFAULT_K = 10;

/** Runs `qj compare <round> (--baseline-round <id> | --baseline <file>)`. */
export async function runCompare(
  args: string[],
  options: CompareCommandOptions,
): Promise<number> {
  assertCompareInvocation(args, options.flags);
  const roundId = args[0].trim();
  const overallOnly = options.flags.overallOnly === true;

  const currentRound = await options.client.rounds.get(roundId);
  assertRoundDone(currentRound);

  const thresholds: CompareThresholds = {
    maxDrop: options.flags.maxDrop ?? DEFAULT_MAX_DROP,
    maxQueryDrop: overallOnly
      ? null
      : (options.flags.maxQueryDrop ?? null),
  };

  const baselineRound = nonEmpty(options.flags.baselineRound);
  if (baselineRound !== undefined) {
    return compareWithRound(
      currentRound,
      baselineRound,
      overallOnly,
      thresholds,
      options,
    );
  }
  return compareWithFile(currentRound, overallOnly, thresholds, options);
}

/**
 * Validates the positional shape and baseline selection. `main` calls this
 * before resolving config so usage mistakes do not surface as missing-config
 * errors.
 */
export function assertCompareInvocation(
  args: string[],
  flags: CompareFlags,
): void {
  const roundId = args[0]?.trim();
  if (roundId === undefined || roundId === "") {
    throw new UsageError("需要 <round-id>。");
  }
  if (args.length > 1) {
    throw new UsageError(`多余的参数: ${args.slice(1).join(" ")}`);
  }

  const baselineRound = nonEmpty(flags.baselineRound);
  const baselineFile = nonEmpty(flags.baseline);
  if (baselineRound !== undefined && baselineFile !== undefined) {
    throw new UsageError("--baseline-round 与 --baseline 不能同时使用。");
  }
  if (baselineRound === undefined && baselineFile === undefined) {
    throw new UsageError(
      "compare 需要 --baseline-round <id> 或 --baseline <file>。",
    );
  }
  if (baselineRound !== undefined && baselineRound === roundId) {
    throw new UsageError(`轮次 ${roundId} 不能与自身比较。`);
  }
  if (flags.overallOnly === true && flags.maxQueryDrop !== undefined) {
    throw new UsageError(
      "--max-query-drop 不能与 --overall-only 同时使用。",
    );
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

async function compareWithRound(
  currentRound: Round,
  baselineId: string,
  overallOnly: boolean,
  thresholds: CompareThresholds,
  options: CompareCommandOptions,
): Promise<number> {
  const currentId = currentRound.id;
  const baselineRound = await options.client.rounds.get(baselineId);
  assertRoundDone(baselineRound);
  if (baselineRound.projectId !== currentRound.projectId) {
    throw new UsageError(
      `基线轮 ${baselineId} 与当前轮 ${currentId} 属于不同项目。`,
    );
  }

  const k = options.flags.k ?? DEFAULT_K;
  const requestOptions = buildMetricsOptions(k, !overallOnly, {
    gain: options.flags.gain,
    weight: options.flags.weight,
    relevanceThreshold: options.flags.relevanceThreshold,
  });
  const baselineMetrics = await options.client.rounds.metrics(
    baselineId,
    requestOptions,
  );
  const currentMetrics = await options.client.rounds.metrics(
    currentId,
    requestOptions,
  );

  return finishComparison(
    metricSetFromMetrics(baselineMetrics, k, !overallOnly),
    metricSetFromMetrics(currentMetrics, k, !overallOnly),
    thresholds,
    {
      baselineSource: "round",
      baselineRoundId: baselineId,
      currentRoundId: currentId,
      perQueryIncluded: !overallOnly,
    },
    options,
  );
}

async function compareWithFile(
  currentRound: Round,
  overallOnly: boolean,
  thresholds: CompareThresholds,
  options: CompareCommandOptions,
): Promise<number> {
  const currentId = currentRound.id;
  const path = nonEmpty(options.flags.baseline);
  if (path === undefined) {
    // assertCompareInvocation already guarantees one source is present.
    throw new UsageError("compare 需要 --baseline <file>。");
  }
  const snapshot = readSnapshot(options.cwd, path);
  if (snapshot.project_id !== currentRound.projectId) {
    throw new UsageError(
      `快照项目 ${snapshot.project_id} 与当前轮 ${currentId} 的项目不一致。`,
    );
  }
  if (snapshot.round_id === currentId) {
    throw new UsageError(
      `快照来自当前轮 ${currentId} 自身，不能与自身比较；请使用其他轮次保存的基线快照。`,
    );
  }

  const settings = resolveSnapshotSettings(snapshot, options.flags);
  const requestOptions = buildMetricsOptions(
    settings.k,
    !overallOnly,
    settings,
  );
  const currentMetrics = await options.client.rounds.metrics(
    currentId,
    requestOptions,
  );

  return finishComparison(
    metricSetFromSnapshot(snapshot),
    metricSetFromMetrics(currentMetrics, settings.k, !overallOnly),
    thresholds,
    {
      baselineSource: "file",
      baselineRoundId: snapshot.round_id,
      currentRoundId: currentId,
      perQueryIncluded: !overallOnly,
    },
    options,
  );
}

interface ResolvedSettings {
  k: number;
  gain: string;
  weight: string;
  relevanceThreshold: number;
}

function resolveSnapshotSettings(
  snapshot: BaselineSnapshot,
  flags: CompareFlags,
): ResolvedSettings {
  if (flags.k !== undefined && flags.k !== snapshot.k) {
    throw new UsageError(
      `快照记录的 k=${snapshot.k} 与 --k ${flags.k} 冲突。`,
    );
  }
  if (flags.gain !== undefined && flags.gain !== snapshot.gain) {
    throw new UsageError(
      `快照记录的 gain=${snapshot.gain} 与 --gain ${flags.gain} 冲突。`,
    );
  }
  if (flags.weight !== undefined && flags.weight !== snapshot.weight) {
    throw new UsageError(
      `快照记录的 weight=${snapshot.weight} 与 --weight ${flags.weight} 冲突。`,
    );
  }
  if (
    flags.relevanceThreshold !== undefined &&
    flags.relevanceThreshold !== snapshot.relevance_threshold
  ) {
    throw new UsageError(
      `快照记录的 relevance_threshold=${snapshot.relevance_threshold} 与 --relevance-threshold ${flags.relevanceThreshold} 冲突。`,
    );
  }

  return {
    k: flags.k ?? snapshot.k,
    gain: flags.gain ?? snapshot.gain,
    weight: flags.weight ?? snapshot.weight,
    relevanceThreshold:
      flags.relevanceThreshold ?? snapshot.relevance_threshold,
  };
}

function readSnapshot(cwd: string, path: string): BaselineSnapshot {
  const target = resolveTarget(cwd, path);
  let raw: string;
  try {
    raw = readFileSync(target, "utf8");
  } catch (error) {
    throw new UsageError(`读取快照 ${target} 失败: ${describeError(error)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new UsageError(`快照 ${target} 不是有效的 JSON: ${describeError(error)}`);
  }
  return parseBaselineSnapshot(parsed);
}

function finishComparison(
  baseline: MetricSet,
  current: MetricSet,
  thresholds: CompareThresholds,
  metadata: {
    baselineSource: "round" | "file";
    baselineRoundId: string;
    currentRoundId: string;
    perQueryIncluded: boolean;
  },
  options: CompareCommandOptions,
): number {
  if (baseline.overall === null) {
    throw new RuntimeError(
      `轮次 ${metadata.baselineRoundId} 没有已定稿的 query（round has no graded pairs）。`,
    );
  }
  if (current.overall === null) {
    throw new RuntimeError(
      `轮次 ${metadata.currentRoundId} 没有已定稿的 query（round has no graded pairs）。`,
    );
  }

  const comparison = compareMetricSets(baseline, current, thresholds, metadata);
  options.stdout(
    options.json ? formatJson(comparison) : formatHuman(comparison),
  );
  return comparison.pass ? EXIT_OK : EXIT_REGRESSION;
}

function metric(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(4);
}

function signed(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return value >= 0 ? `+${value.toFixed(4)}` : value.toFixed(4);
}

function formatHuman(comparison: Comparison): string {
  const lines = [
    `baseline ${comparison.baseline.round_id} → current ${comparison.current.round_id} (k=${comparison.k})`,
    `baseline overall: ${metric(comparison.baseline.overall_ndcg_at_k)}`,
    `current overall:  ${metric(comparison.current.overall_ndcg_at_k)}`,
    `overall delta: ${signed(comparison.overall_delta)} (max drop ${comparison.thresholds.max_drop})`,
  ];

  if (!comparison.per_query_included) {
    lines.push("per-query gating: skipped (--overall-only)");
  } else {
    lines.push(`shared queries: ${comparison.shared_queries}`);
    if (comparison.regressions.length === 0) {
      lines.push("regressions: none");
    } else {
      lines.push(`regressions (${comparison.regressions.length}):`);
      for (const regression of comparison.regressions) {
        lines.push(
          `  ${regression.query_id} "${regression.query_text}" ${metric(regression.baseline)} → ${metric(regression.current)} (delta ${signed(regression.delta)})`,
        );
      }
    }
  }

  lines.push(`conclusion: ${comparison.pass ? "pass" : "fail"}`);
  return `${lines.join("\n")}\n`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
