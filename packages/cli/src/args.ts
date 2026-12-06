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

export interface ParsedGlobalArgs {
  flags: GlobalFlags;
  round: RoundFlags;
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

/** True when any round-only flag was supplied. */
export function hasRoundFlags(flags: RoundFlags): boolean {
  return Object.values(flags).some((value) => value !== undefined);
}

function parseTopN(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new UsageError("--top-n 必须是正整数");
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
      options: { ...GLOBAL_OPTIONS, ...ROUND_OPTIONS },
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

  return {
    flags,
    round,
    positionals,
    help: values.help === true,
    version: values.version === true,
  };
}
