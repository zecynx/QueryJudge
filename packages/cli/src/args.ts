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

export interface ParsedGlobalArgs {
  flags: GlobalFlags;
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
      options: GLOBAL_OPTIONS,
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

  return {
    flags,
    positionals,
    help: values.help === true,
    version: values.version === true,
  };
}
