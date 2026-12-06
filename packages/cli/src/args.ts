import { parseArgs } from "node:util";
import { UsageError } from "./errors.js";

/** Options shared by every `qj` subcommand. */
export interface GlobalFlags {
  baseUrl?: string;
  token?: string;
  apiPrefix?: string;
  timeoutMs?: number;
  intervalMs?: number;
  configPath?: string;
  json?: boolean;
}

/** Flags specific to the `round` command group. */
export interface RoundFlags {
  project?: string;
  name?: string;
  searchSource?: string;
  querySet?: string;
  topN?: number;
  judging?: string;
  start?: boolean;
  wait?: boolean;
}

export type ExportFormat = "json" | "csv";

/** Flags specific to the `export` command group. */
export interface ExportFlags {
  project?: string;
  output?: string;
  format?: ExportFormat;
  k?: number;
  gain?: "exp" | "linear";
  weight?: "frequency" | "none";
  relevanceThreshold?: number;
}

export interface ParsedGlobalArgs {
  flags: GlobalFlags;
  round: RoundFlags;
  export: ExportFlags;
  positionals: string[];
  help: boolean;
  version: boolean;
}

const GLOBAL_OPTIONS = {
  "base-url": { type: "string" },
  token: { type: "string" },
  "api-prefix": { type: "string" },
  timeout: { type: "string" },
  interval: { type: "string" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

const ROUND_OPTIONS = {
  project: { type: "string" },
  name: { type: "string" },
  "search-source": { type: "string" },
  "query-set": { type: "string" },
  "top-n": { type: "string" },
  judging: { type: "string" },
  start: { type: "boolean" },
  wait: { type: "boolean" },
} as const;

const EXPORT_OPTIONS = {
  output: { type: "string", short: "o" },
  format: { type: "string" },
  k: { type: "string" },
  gain: { type: "string" },
  weight: { type: "string" },
  "relevance-threshold": { type: "string" },
} as const;

/** True when any round-only flag was supplied. */
export function hasRoundFlags(flags: RoundFlags): boolean {
  return Object.values(flags).some((value) => value !== undefined);
}

/** True when a round flag that `export` does not share (`--project` is shared) was supplied. */
export function hasRoundOnlyFlags(flags: RoundFlags): boolean {
  return (
    flags.name !== undefined ||
    flags.searchSource !== undefined ||
    flags.querySet !== undefined ||
    flags.topN !== undefined ||
    flags.judging !== undefined ||
    flags.start === true ||
    flags.wait === true
  );
}

/** True when an export-only flag was supplied. `--project` is shared with `round`. */
export function hasExportOnlyFlags(flags: ExportFlags): boolean {
  return (
    flags.output !== undefined ||
    flags.format !== undefined ||
    flags.k !== undefined ||
    flags.gain !== undefined ||
    flags.weight !== undefined ||
    flags.relevanceThreshold !== undefined
  );
}

function parseTopN(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new UsageError("--top-n 必须是正整数");
  }
  return value;
}

/** `--k` carries a single positive cut-off so the CSV has one NDCG column. */
function parseK(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new UsageError("--k 必须是单个正整数");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new UsageError("--k 必须是单个正整数");
  }
  return value;
}

function parseFormat(raw: string): ExportFormat {
  if (raw !== "json" && raw !== "csv") {
    throw new UsageError("--format 必须是 json 或 csv");
  }
  return raw;
}

function parseGain(raw: string): "exp" | "linear" {
  if (raw !== "exp" && raw !== "linear") {
    throw new UsageError("--gain 必须是 exp 或 linear");
  }
  return raw;
}

function parseWeight(raw: string): "frequency" | "none" {
  if (raw !== "frequency" && raw !== "none") {
    throw new UsageError("--weight 必须是 frequency 或 none");
  }
  return raw;
}

function parseThreshold(raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new UsageError("--relevance-threshold 必须是数字");
  }
  return value;
}

/** Parses a positive number of seconds into milliseconds. */
function secondsToMs(value: string, option: string): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new UsageError(`--${option} 必须是正数（单位：秒）`);
  }
  return Math.round(seconds * 1000);
}

/** Parses global flags and positional command words, rejecting unknown options. */
export function parseGlobalArgs(argv: string[]): ParsedGlobalArgs {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: { ...GLOBAL_OPTIONS, ...ROUND_OPTIONS, ...EXPORT_OPTIONS },
      strict: true,
      allowPositionals: true,
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }

  const flags: GlobalFlags = {};
  if (values["base-url"] !== undefined) {
    flags.baseUrl = String(values["base-url"]);
  }
  if (values.token !== undefined) {
    flags.token = String(values.token);
  }
  if (values["api-prefix"] !== undefined) {
    flags.apiPrefix = String(values["api-prefix"]);
  }
  if (values.timeout !== undefined) {
    flags.timeoutMs = secondsToMs(String(values.timeout), "timeout");
  }
  if (values.interval !== undefined) {
    flags.intervalMs = secondsToMs(String(values.interval), "interval");
  }
  if (values.config !== undefined) {
    flags.configPath = String(values.config);
  }
  flags.json = values.json === true;

  const round: RoundFlags = {};
  if (values.project !== undefined) {
    round.project = String(values.project);
  }
  if (values.name !== undefined) {
    round.name = String(values.name);
  }
  if (values["search-source"] !== undefined) {
    round.searchSource = String(values["search-source"]);
  }
  if (values["query-set"] !== undefined) {
    round.querySet = String(values["query-set"]);
  }
  if (values["top-n"] !== undefined) {
    round.topN = parseTopN(String(values["top-n"]));
  }
  if (values.judging !== undefined) {
    round.judging = String(values.judging);
  }
  if (values.start === true) {
    round.start = true;
  }
  if (values.wait === true) {
    round.wait = true;
  }

  const exportFlags: ExportFlags = {};
  // `--project` is shared by `round` and `export labels|performance`.
  if (values.project !== undefined) {
    exportFlags.project = String(values.project);
  }
  if (values.output !== undefined) {
    exportFlags.output = String(values.output);
  }
  if (values.format !== undefined) {
    exportFlags.format = parseFormat(String(values.format));
  }
  if (values.k !== undefined) {
    exportFlags.k = parseK(String(values.k));
  }
  if (values.gain !== undefined) {
    exportFlags.gain = parseGain(String(values.gain));
  }
  if (values.weight !== undefined) {
    exportFlags.weight = parseWeight(String(values.weight));
  }
  if (values["relevance-threshold"] !== undefined) {
    exportFlags.relevanceThreshold = parseThreshold(
      String(values["relevance-threshold"]),
    );
  }

  return {
    flags,
    round,
    export: exportFlags,
    positionals,
    help: values.help === true,
    version: values.version === true,
  };
}
