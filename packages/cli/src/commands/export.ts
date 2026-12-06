import { writeFileSync } from "node:fs";
import type { MetricsOptions, QueryJudgeClient } from "@queryjudge/api-client";
import type { ExportFlags } from "../args.js";
import { EXIT_OK, UsageError } from "../errors.js";
import { formatJson, metricsToCsv } from "../format.js";

/** Inputs shared by the `export` subcommands. */
export interface ExportCommandOptions {
  /** API client; tests inject a fake, production resolves config and builds one. */
  client: QueryJudgeClient;
  flags: ExportFlags;
  stdout: (text: string) => void;
  /** Binary sink used for `-o -` and for byte payloads that default to stdout. */
  stdoutBytes: (bytes: Uint8Array) => void;
}

const DEFAULT_K = 10;
const EXPORT_ACTIONS = new Set(["metrics", "labels", "performance", "project"]);

/** Runs `qj export <metrics|labels|performance|project>`. */
export async function runExport(
  args: string[],
  options: ExportCommandOptions,
): Promise<number> {
  assertExportInvocation(args, options.flags);
  const [action, ...rest] = args;
  switch (action) {
    case "metrics":
      return exportMetrics(rest[0], options);
    case "labels":
      return exportLabels(options);
    case "performance":
      return exportPerformance(options);
    case "project":
      return exportProject(rest[0], options);
    default:
      // assertExportInvocation already rejects unknown actions.
      throw new UsageError(`未知 export 子命令: ${action}`);
  }
}

function requireProject(flags: ExportFlags): string {
  const project = flags.project?.trim();
  if (project === undefined || project === "") {
    throw new UsageError("需要 --project <id>。");
  }
  return project;
}

function requireSinglePositional(args: string[], message: string): string {
  const id = args[0]?.trim();
  if (id === undefined || id === "") {
    throw new UsageError(message);
  }
  if (args.length > 1) {
    throw new UsageError(`多余的参数: ${args.slice(1).join(" ")}`);
  }
  return id;
}

/**
 * Validates the subcommand, positional shape, and required output target.
 * `main` calls this before resolving config so usage mistakes do not surface as
 * missing-config errors.
 */
export function assertExportInvocation(
  args: string[],
  flags: ExportFlags,
): void {
  const [action, ...rest] = args;
  if (action === undefined) {
    throw new UsageError(
      "export 需要子命令: metrics, labels, performance, project。",
    );
  }
  if (!EXPORT_ACTIONS.has(action)) {
    throw new UsageError(`未知 export 子命令: ${action}`);
  }

  switch (action) {
    case "metrics":
      requireSinglePositional(rest, "需要 <round-id>。");
      break;
    case "project":
      requireSinglePositional(rest, "需要 <project-id>。");
      break;
    case "labels":
    case "performance":
      if (rest.length > 0) {
        throw new UsageError(`多余的参数: ${rest.join(" ")}`);
      }
      requireProject(flags);
      break;
  }

  if (
    (action === "labels" || action === "project") &&
    flags.output === undefined
  ) {
    throw new UsageError(
      `export ${action} 是二进制导出，需要 -o <file> 或 -o -。`,
    );
  }
}

async function exportMetrics(
  roundId: string,
  options: ExportCommandOptions,
): Promise<number> {
  const k = options.flags.k ?? DEFAULT_K;
  const metricsOptions: MetricsOptions = { k: [k], perQuery: true };
  if (options.flags.gain !== undefined) {
    metricsOptions.gain = options.flags.gain;
  }
  if (options.flags.weight !== undefined) {
    metricsOptions.weight = options.flags.weight;
  }
  if (options.flags.relevanceThreshold !== undefined) {
    metricsOptions.relevanceThreshold = options.flags.relevanceThreshold;
  }

  const metrics = await options.client.rounds.metrics(roundId, metricsOptions);
  const format = options.flags.format ?? "json";
  if (format === "csv") {
    emitText(options, metricsToCsv(metrics, k));
  } else {
    emitText(options, formatJson(metrics));
  }
  return EXIT_OK;
}

async function exportLabels(options: ExportCommandOptions): Promise<number> {
  const project = requireProject(options.flags);
  const bytes = await options.client.exports.labelsCsv(project);
  emitBytes(options, bytes, { required: true });
  return EXIT_OK;
}

async function exportPerformance(
  options: ExportCommandOptions,
): Promise<number> {
  const project = requireProject(options.flags);
  if ((options.flags.format ?? "json") === "csv") {
    const bytes = await options.client.exports.performanceCsv(project);
    // Performance CSV is text-with-BOM; unlike labels/project it may default
    // to stdout when no `-o` is supplied.
    emitBytes(options, bytes, { required: false });
  } else {
    const report = await options.client.performance.get(project);
    emitText(options, formatJson(report));
  }
  return EXIT_OK;
}

async function exportProject(
  projectId: string,
  options: ExportCommandOptions,
): Promise<number> {
  const bytes = await options.client.exports.projectArchive(projectId);
  emitBytes(options, bytes, { required: true });
  return EXIT_OK;
}

function emitText(options: ExportCommandOptions, text: string): void {
  const target = options.flags.output;
  if (target === undefined || target === "-") {
    options.stdout(text);
    return;
  }
  writeTextFile(target, text);
}

function emitBytes(
  options: ExportCommandOptions,
  bytes: Uint8Array,
  opts: { required: boolean },
): void {
  const target = options.flags.output;
  if (target === "-") {
    options.stdoutBytes(bytes);
    return;
  }
  if (target === undefined) {
    if (opts.required) {
      throw new UsageError("二进制导出需要 -o <file> 或 -o -。");
    }
    options.stdoutBytes(bytes);
    return;
  }
  writeBytesFile(target, bytes);
}

function writeTextFile(path: string, text: string): void {
  try {
    writeFileSync(path, text, "utf8");
  } catch (error) {
    throw new UsageError(`写入 ${path} 失败: ${describeError(error)}`);
  }
}

function writeBytesFile(path: string, bytes: Uint8Array): void {
  try {
    writeFileSync(path, bytes);
  } catch (error) {
    throw new UsageError(`写入 ${path} 失败: ${describeError(error)}`);
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
