import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { GlobalFlags } from "./args.js";
import { RuntimeError, UsageError } from "./errors.js";

export const DEFAULT_API_PREFIX = "/v1";
export const DEFAULT_TIMEOUT_MS = 10_000;

/** Effective configuration for one CLI invocation. */
export interface ResolvedConfig {
  baseUrl: string;
  token: string;
  apiPrefix: string;
  requestTimeoutMs: number;
  configPath: string;
}

/** Shape of the on-disk config file. */
export interface ConfigFile {
  baseUrl?: string;
  token?: string;
  apiPrefix?: string;
}

export interface ConfigPathInput {
  env: NodeJS.ProcessEnv;
  home?: string;
}

/** Resolves `$XDG_CONFIG_HOME/queryjudge/config.json`, else `~/.config/...`. */
export function defaultConfigPath(input: ConfigPathInput): string {
  const xdg = input.env.XDG_CONFIG_HOME?.trim();
  const base =
    xdg !== undefined && xdg !== ""
      ? xdg
      : join(input.home ?? input.env.HOME ?? homedir(), ".config");
  return join(base, "queryjudge", "config.json");
}

function readConfigFile(configPath: string): ConfigFile {
  let text: string;
  try {
    text = readFileSync(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw new RuntimeError(`无法读取配置文件: ${configPath}`, { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new RuntimeError(`配置文件不是有效的 JSON: ${configPath}`, {
      cause: error,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new RuntimeError(`配置文件必须是 JSON 对象: ${configPath}`);
  }

  const file = parsed as Record<string, unknown>;
  const result: ConfigFile = {};
  for (const key of ["baseUrl", "token", "apiPrefix"] as const) {
    const value = file[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== "string") {
      // Never include the value: it may be a malformed token.
      throw new RuntimeError(`配置项 ${key} 必须是字符串: ${configPath}`);
    }
    result[key] = value;
  }
  return result;
}

function pick(
  flag: string | undefined,
  env: string | undefined,
  file: string | undefined,
): string | undefined {
  for (const value of [flag, env, file]) {
    if (value !== undefined) {
      return value.trim();
    }
  }
  return undefined;
}

function validateTimeout(timeoutMs: number, source: string): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new UsageError(`${source} 必须是正数（毫秒）`);
  }
  return timeoutMs;
}

function envTimeout(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.QUERYJUDGE_TIMEOUT_MS?.trim();
  if (raw === undefined || raw === "") {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new UsageError("QUERYJUDGE_TIMEOUT_MS 必须是正数（毫秒）");
  }
  return value;
}

/**
 * Resolves configuration with flags taking precedence over environment
 * variables, which take precedence over the config file.
 */
export function resolveConfig(input: {
  flags: GlobalFlags;
  env: NodeJS.ProcessEnv;
  configPath?: string;
  home?: string;
}): ResolvedConfig {
  const configPath =
    input.configPath ??
    input.flags.configPath ??
    defaultConfigPath({ env: input.env, home: input.home });
  const file = readConfigFile(configPath);

  const baseUrl = pick(
    input.flags.baseUrl,
    input.env.QUERYJUDGE_BASE_URL,
    file.baseUrl,
  );
  if (baseUrl === undefined || baseUrl === "") {
    throw new UsageError(
      "缺少 baseUrl：请使用 --base-url、QUERYJUDGE_BASE_URL 或 qj config set 配置。",
    );
  }

  const token = pick(
    input.flags.token,
    input.env.QUERYJUDGE_API_TOKEN,
    file.token,
  );
  if (token === undefined || token === "") {
    throw new UsageError(
      "缺少 API token：请使用 --token、QUERYJUDGE_API_TOKEN 或 qj config set 配置。",
    );
  }

  const apiPrefix =
    pick(
      input.flags.apiPrefix,
      input.env.QUERYJUDGE_API_PREFIX,
      file.apiPrefix,
    ) || DEFAULT_API_PREFIX;

  const requestTimeoutMs =
    input.flags.timeoutMs !== undefined
      ? validateTimeout(input.flags.timeoutMs, "--timeout")
      : envTimeout(input.env) ?? DEFAULT_TIMEOUT_MS;

  return {
    baseUrl,
    token,
    apiPrefix,
    requestTimeoutMs,
    configPath,
  };
}

/** Redacts a token, keeping only its final four characters visible. */
export function redactToken(token: string): string {
  return token.length > 4 ? `****${token.slice(-4)}` : "****";
}

/**
 * Writes the config file with owner-only permissions, replacing an existing
 * file atomically through a temporary file in the same directory.
 */
export function writeConfig(
  configPath: string,
  value: { baseUrl: string; token: string; apiPrefix?: string },
): void {
  const baseUrl = value.baseUrl.trim();
  const token = value.token.trim();
  if (baseUrl === "") {
    throw new UsageError("baseUrl 不能为空。");
  }
  if (token === "") {
    throw new UsageError("API token 不能为空。");
  }

  const file: ConfigFile = { baseUrl, token };
  if (value.apiPrefix !== undefined) {
    file.apiPrefix = value.apiPrefix;
  }

  const directory = dirname(configPath);
  const directoryExisted = existsSync(directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!directoryExisted) {
    // mkdir mode is filtered by the umask; enforce the intended 0700.
    chmodSync(directory, 0o700);
  }

  const temporary = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, {
      mode: 0o600,
    });
    chmodSync(temporary, 0o600);
    renameSync(temporary, configPath);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new RuntimeError(`无法写入配置文件: ${configPath}`, { cause: error });
  }
}
