import { readFileSync } from "node:fs";
import { parseGlobalArgs, type GlobalFlags } from "./args.js";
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
export type { GlobalFlags } from "./args.js";
export type { ResolvedConfig } from "./config.js";

/** Injectable process dependencies, used by tests and later commands. */
export interface CliDeps {
  env: NodeJS.ProcessEnv;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
  home?: string;
}

const USAGE = `Usage: qj <command> [options]

Commands:
  config set       Write the config file
  config show      Print the effective config (token redacted)
  config path      Print the config file path

Global options:
  --base-url <url>       Override the QueryJudge origin
  --token <token>        Override the API token
  --api-prefix <prefix>  API prefix (default /v1, legacy /api)
  --timeout <seconds>    Per-request timeout in seconds
  --interval <seconds>   Polling interval in seconds
  --config <path>        Config file path
  --json                 Machine-readable output where supported
  -h, --help             Show this help
  -v, --version          Show the version
`;

const KNOWN_FUTURE_COMMANDS = new Set([
  "rounds",
  "export",
  "baseline",
  "compare",
]);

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
    stderr: (text) => process.stderr.write(text),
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
    if (command === "config") {
      return runConfig([command, ...rest], parsed.flags, deps);
    }
    if (KNOWN_FUTURE_COMMANDS.has(command)) {
      throw new UsageError(`子命令尚未实现: ${command}`);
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
