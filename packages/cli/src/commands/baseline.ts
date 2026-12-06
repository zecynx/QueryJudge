import type { QueryJudgeClient } from "@queryjudge/api-client";
import type { BaselineFlags } from "../args.js";
import {
  BASELINE_FORMAT,
  assertRoundDone,
  buildMetricsOptions,
  metricSetFromMetrics,
  type BaselineSnapshot,
} from "../compare.js";
import { EXIT_OK, UsageError } from "../errors.js";
import { formatJson } from "../format.js";
import { atomicWrite, resolveTarget } from "./export.js";

/** Inputs for `qj baseline save`. */
export interface BaselineCommandOptions {
  /** API client; tests inject a fake, production resolves config and builds one. */
  client: QueryJudgeClient;
  flags: BaselineFlags;
  /** Base directory for relative `-o` paths. */
  cwd: string;
  now: () => number;
  stdout: (text: string) => void;
}

const DEFAULT_K = 10;
const BASELINE_ACTIONS = new Set(["save"]);

/** Runs `qj baseline <save>`. */
export async function runBaseline(
  args: string[],
  options: BaselineCommandOptions,
): Promise<number> {
  assertBaselineInvocation(args, options.flags);
  const [action, ...rest] = args;
  switch (action) {
    case "save":
      return saveBaseline(requireRoundId(rest), options);
    default:
      // assertBaselineInvocation already rejects unknown actions.
      throw new UsageError(`未知 baseline 子命令: ${action}`);
  }
}

/**
 * Validates the subcommand and positional shape. `main` calls this before
 * resolving config so usage mistakes do not surface as missing-config errors.
 */
export function assertBaselineInvocation(
  args: string[],
  flags: BaselineFlags,
): void {
  const [action, ...rest] = args;
  if (action === undefined) {
    throw new UsageError("baseline 需要子命令: save。");
  }
  if (!BASELINE_ACTIONS.has(action)) {
    throw new UsageError(`未知 baseline 子命令: ${action}`);
  }
  requireRoundId(rest);
  if (flags.output === undefined || flags.output.trim() === "") {
    throw new UsageError("baseline save 需要 -o <file>（- 表示 stdout）。");
  }
}

function requireRoundId(args: string[]): string {
  const id = args[0]?.trim();
  if (id === undefined || id === "") {
    throw new UsageError("需要 <round-id>。");
  }
  if (args.length > 1) {
    throw new UsageError(`多余的参数: ${args.slice(1).join(" ")}`);
  }
  return id;
}

async function saveBaseline(
  roundId: string,
  options: BaselineCommandOptions,
): Promise<number> {
  const round = await options.client.rounds.get(roundId);
  assertRoundDone(round);

  const k = options.flags.k ?? DEFAULT_K;
  const metrics = await options.client.rounds.metrics(
    roundId,
    buildMetricsOptions(k, true, {
      gain: options.flags.gain,
      weight: options.flags.weight,
      relevanceThreshold: options.flags.relevanceThreshold,
    }),
  );
  const set = metricSetFromMetrics(metrics, k, true);

  const snapshot: BaselineSnapshot = {
    format: BASELINE_FORMAT,
    created_at: new Date(options.now()).toISOString(),
    project_id: round.projectId,
    round_id: round.id,
    round_name: round.name,
    round_status: round.status,
    k,
    gain: metrics.gain,
    weight: metrics.weight,
    relevance_threshold: metrics.relevance_threshold,
    overall_ndcg_at_k: set.overall,
    per_query: [...set.perQuery].map(([queryId, entry]) => ({
      query_id: queryId,
      query_text: entry.queryText,
      ndcg_at_k: entry.ndcgAtK,
    })),
  };

  const text = formatJson(snapshot);
  const target = options.flags.output;
  if (target === "-" || target === undefined) {
    options.stdout(text);
    return EXIT_OK;
  }
  atomicWrite(resolveTarget(options.cwd, target), text);
  return EXIT_OK;
}
