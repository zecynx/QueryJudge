import { readFileSync } from "node:fs";
import {
  createClient,
  type QueryJudgeClient,
} from "@queryjudge/api-client";
import {
  hasCompareOnlyFlags,
  hasMetricFlags,
  hasRoundFlags,
  hasRoundOnlyFlags,
  parseGlobalArgs,
  type BaselineFlags,
  type CompareFlags,
  type ExportFlags,
  type GlobalFlags,
  type RoundFlags,
} from "./args.js";
import {
  assertBaselineInvocation,
  runBaseline,
} from "./commands/baseline.js";
import {
  assertCompareInvocation,
  runCompare,
} from "./commands/compare.js";
import {
  assertExportInvocation,
  runExport,
} from "./commands/export.js";
import { assertRoundInvocation, runRound } from "./commands/rounds.js";
import {
  defaultConfigPath,
  redactToken,
  resolveConfig,
  writeConfig,
} from "./config.js";
import {
  ConfigError,
  EXIT_OK,
  EXIT_REGRESSION,
  EXIT_RUNTIME,
  EXIT_USAGE,
  RuntimeError,
  UsageError,
} from "./errors.js";

export { EXIT_OK, EXIT_REGRESSION, EXIT_RUNTIME, EXIT_USAGE };
export { RuntimeError, UsageError } from "./errors.js";
export { ConfigError } from "./errors.js";
export type {
  BaselineFlags,
  CompareFlags,
  ExportFlags,
  GlobalFlags,
  RoundFlags,
} from "./args.js";
export type { ResolvedConfig } from "./config.js";

/** Injectable process dependencies, used by tests and later commands. */
export interface CliDeps {
  env: NodeJS.ProcessEnv;
  stdout: (text: string) => void;
  /** Binary sink for byte exports (`-o -` and default-stdout CSV). */
  stdoutBytes: (bytes: Uint8Array) => void;
  stderr: (text: string) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
  home?: string;
  /** Working directory for relative `-o` paths and default export filenames. */
  cwd?: string;
  /**
   * Pre-built API client. Tests and embedders set this to avoid config
   * resolution and network setup; production builds one from resolved config.
   */
  client?: QueryJudgeClient;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 1_800_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;

const USAGE = `Usage: qj <command> [options]

Commands:
  config set       Write the config file
  config show      Print the effective config (token redacted)
  config path      Print the config file path
  round create     Create a round (optionally start and wait)
  round start      Start a round
  round wait       Wait for a round to reach done
  export metrics   Export round metrics (JSON or CSV)
  export labels    Export gold labels CSV
  export performance  Export a project performance report (JSON or CSV)
  export project   Export a project archive (tar.gz)
  baseline save    Save a queryjudge.baseline/v1 snapshot of a done round
  compare          Compare a round with a baseline round or snapshot file

Export options:
  --project <id>         Project id for labels/performance
  --format json|csv      Output format (default json)
  -o, --output <path>    Output file (default labels.csv / export.tar.gz); - is stdout
  --k <n>                Single NDCG cut-off for metrics (default 10)
  --gain exp|linear      Gain function for metrics
  --weight frequency|none  Weight function for metrics
  --relevance-threshold <n>  Relevance threshold for metrics

Compare options:
  --baseline-round <id>  Compare against another done round in the same project
  --baseline <file>      Compare against a queryjudge.baseline/v1 snapshot
  --max-drop <n>         Tolerated overall NDCG drop (default 0.02)
  --max-query-drop <n>   Tolerated NDCG drop per shared query (default off)
  --overall-only         Skip per-query gating (rejects --max-query-drop)

Global options:
  --base-url <url>       Override the QueryJudge origin
  --token <token>        Override the API token
  --api-prefix <prefix>  API prefix (default /v1, legacy /api)
  --timeout <seconds>    Command deadline in seconds (default 1800)
  --interval <seconds>   Polling interval in seconds (default 5)
  --config <path>        Config file path
  --json                 Machine-readable output where supported
  -h, --help             Show this help
  -v, --version          Show the version
`;

function readVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function sanitize(message: string, secrets: Array<string | undefined>): string {
  let result = message;
  for (const secret of secrets) {
    if (secret !== undefined && secret !== "") {
      result = result.split(secret).join(redactToken(secret));
    }
  }
  return result;
}

function configPathFor(flags: GlobalFlags, deps: CliDeps): string {
  return (
    flags.configPath ??
    defaultConfigPath({ env: deps.env, home: deps.home })
  );
}

function createConfiguredClient(
  flags: GlobalFlags,
  deps: CliDeps,
): QueryJudgeClient {
  const config = resolveConfig({
    flags,
    env: deps.env,
    configPath: configPathFor(flags, deps),
    home: deps.home,
  });
  return createClient({
    baseUrl: config.baseUrl,
    token: config.token,
    apiPrefix: config.apiPrefix,
    timeoutMs: config.requestTimeoutMs,
    fetch: deps.fetch,
  });
}

function runRoundCommand(
  args: string[],
  flags: GlobalFlags,
  roundFlags: RoundFlags,
  deps: CliDeps,
): Promise<number> {
  // Validate the subcommand before config resolution so `qj round` alone is a
  // usage error even when no config exists.
  assertRoundInvocation(args);
  const client = deps.client ?? createConfiguredClient(flags, deps);
  return runRound(args, {
    client,
    flags: roundFlags,
    json: flags.json === true,
    timeoutMs: flags.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
    intervalMs: flags.intervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    now: deps.now,
    sleep: deps.sleep,
    stdout: deps.stdout,
  });
}

function runExportCommand(
  args: string[],
  flags: GlobalFlags,
  exportFlags: ExportFlags,
  deps: CliDeps,
): Promise<number> {
  // Validate before config resolution so `qj export` alone is a usage error even
  // when no config exists.
  assertExportInvocation(args, exportFlags);
  const client = deps.client ?? createConfiguredClient(flags, deps);
  return runExport(args, {
    client,
    flags: exportFlags,
    cwd: deps.cwd ?? process.cwd(),
    stdout: deps.stdout,
    stdoutBytes: deps.stdoutBytes,
  });
}

function runBaselineCommand(
  args: string[],
  flags: GlobalFlags,
  baselineFlags: BaselineFlags,
  deps: CliDeps,
): Promise<number> {
  // Validate before config resolution so `qj baseline` alone is a usage error
  // even when no config exists.
  assertBaselineInvocation(args, baselineFlags);
  const client = deps.client ?? createConfiguredClient(flags, deps);
  return runBaseline(args, {
    client,
    flags: baselineFlags,
    cwd: deps.cwd ?? process.cwd(),
    now: deps.now,
    stdout: deps.stdout,
  });
}

function runCompareCommand(
  args: string[],
  flags: GlobalFlags,
  compareFlags: CompareFlags,
  deps: CliDeps,
): Promise<number> {
  // Validate before config resolution so `qj compare` alone is a usage error
  // even when no config exists.
  assertCompareInvocation(args, compareFlags);
  const client = deps.client ?? createConfiguredClient(flags, deps);
  return runCompare(args, {
    client,
    flags: compareFlags,
    json: flags.json === true,
    cwd: deps.cwd ?? process.cwd(),
    stdout: deps.stdout,
  });
}

function runConfig(
  positionals: string[],
  flags: GlobalFlags,
  deps: CliDeps,
): number {
  const action = positionals[1];
  const configPath = configPathFor(flags, deps);

  switch (action) {
    case "set": {
      if (flags.baseUrl === undefined || flags.baseUrl.trim() === "") {
        throw new UsageError(
          "config set 需要 --base-url <url> 和 --token <token>。",
        );
      }
      if (flags.token === undefined || flags.token.trim() === "") {
        throw new UsageError(
          "config set 需要 --base-url <url> 和 --token <token>。",
        );
      }
      writeConfig(configPath, {
        baseUrl: flags.baseUrl,
        token: flags.token,
        apiPrefix: flags.apiPrefix,
      });
      deps.stdout(`${configPath}\n`);
      return EXIT_OK;
    }
    case "show": {
      const config = resolveConfig({
        flags,
        env: deps.env,
        configPath,
        home: deps.home,
      });
      const redacted = redactToken(config.token);
      if (flags.json) {
        deps.stdout(
          `${JSON.stringify({ ...config, token: redacted }, null, 2)}\n`,
        );
      } else {
        deps.stdout(`baseUrl: ${config.baseUrl}\n`);
        deps.stdout(`token: ${redacted}\n`);
        deps.stdout(`apiPrefix: ${config.apiPrefix}\n`);
        deps.stdout(`requestTimeoutMs: ${config.requestTimeoutMs}\n`);
        deps.stdout(`configPath: ${config.configPath}\n`);
      }
      return EXIT_OK;
    }
    case "path":
      deps.stdout(`${configPath}\n`);
      return EXIT_OK;
    case undefined:
      throw new UsageError("config 需要子命令: set, show, path。");
    default:
      throw new UsageError(`未知 config 子命令: ${action}`);
  }
}

/** Runs the CLI and returns the process exit code. */
export async function main(
  argv: string[],
  overrides: Partial<CliDeps> = {},
): Promise<number> {
  const deps: CliDeps = {
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stdoutBytes: (bytes) => process.stdout.write(bytes),
    stderr: (text) => process.stderr.write(text),
    cwd: process.cwd(),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ...overrides,
  };

  let flagToken: string | undefined;
  try {
    const parsed = parseGlobalArgs(argv);
    flagToken = parsed.flags.token;

    if (parsed.help) {
      deps.stdout(USAGE);
      return EXIT_OK;
    }
    if (parsed.version) {
      deps.stdout(`${readVersion()}\n`);
      return EXIT_OK;
    }

    const [command, ...rest] = parsed.positionals;
    if (command === undefined) {
      deps.stderr(USAGE);
      return EXIT_USAGE;
    }
    if (
      command !== "round" &&
      command !== "export" &&
      hasRoundFlags(parsed.round)
    ) {
      throw new UsageError("--project、--name 等选项仅用于 round 和 export 命令。");
    }
    if (command === "export" && hasRoundOnlyFlags(parsed.round)) {
      throw new UsageError("--name 等选项仅用于 round 命令。");
    }
    if (command !== "export" && parsed.export.format !== undefined) {
      throw new UsageError("--format 仅用于 export 命令。");
    }
    if (
      command !== "export" &&
      command !== "baseline" &&
      parsed.export.output !== undefined
    ) {
      throw new UsageError("-o/--output 仅用于 export 和 baseline 命令。");
    }
    if (
      command !== "export" &&
      command !== "baseline" &&
      command !== "compare" &&
      hasMetricFlags(parsed.export)
    ) {
      throw new UsageError(
        "--k、--gain、--weight 等选项仅用于 export、baseline 和 compare 命令。",
      );
    }
    if (command !== "compare" && hasCompareOnlyFlags(parsed.compare)) {
      throw new UsageError(
        "--baseline、--overall-only、--max-drop 等选项仅用于 compare 命令。",
      );
    }
    if (command === "config") {
      return runConfig([command, ...rest], parsed.flags, deps);
    }
    if (command === "round") {
      return await runRoundCommand(rest, parsed.flags, parsed.round, deps);
    }
    if (command === "export") {
      return await runExportCommand(rest, parsed.flags, parsed.export, deps);
    }
    if (command === "baseline") {
      return await runBaselineCommand(rest, parsed.flags, parsed.baseline, deps);
    }
    if (command === "compare") {
      return await runCompareCommand(rest, parsed.flags, parsed.compare, deps);
    }
    throw new UsageError(`未知子命令: ${command}`);
  } catch (error) {
    const message = sanitize(
      error instanceof Error ? error.message : String(error),
      [deps.env.QUERYJUDGE_API_TOKEN, flagToken],
    );
    deps.stderr(`qj: ${message}\n`);
    if (error instanceof ConfigError || error instanceof UsageError) {
      // Config-file failures are configuration errors: exit 2, not 3.
      deps.stderr("运行 qj --help 查看用法。\n");
      return EXIT_USAGE;
    }
    if (error instanceof RuntimeError) {
      return EXIT_RUNTIME;
    }
    return EXIT_RUNTIME;
  }
}
