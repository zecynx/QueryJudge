export interface McpConfig {
  baseUrl: string;
  token: string;
  timeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/** Matches the worker's generated tokens: `qj_` + 32 bytes as lowercase hex. */
const TOKEN_PATTERN = /^qj_[0-9a-f]{64}$/;

function configExample(): string {
  return JSON.stringify(
    {
      mcpServers: {
        queryjudge: {
          command: "npx",
          args: ["-y", "@queryjudge/mcp"],
          env: {
            QUERYJUDGE_BASE_URL: "https://queryjudge.example.com",
            QUERYJUDGE_API_TOKEN: "<your-token>",
          },
        },
      },
    },
    null,
    2,
  );
}

function codexConfigExample(): string {
  return [
    "[mcp_servers.queryjudge]",
    'command = "npx"',
    'args = ["-y", "@queryjudge/mcp"]',
    'env = { QUERYJUDGE_BASE_URL = "https://queryjudge.example.com", QUERYJUDGE_API_TOKEN = "<your-token>" }',
  ].join("\n");
}

function configurationHelp(problems: string[]): string {
  const example = configExample();
  return [
    "QueryJudge MCP configuration error:",
    ...problems.map((problem) => `- ${problem}`),
    "",
    "Set both QUERYJUDGE_BASE_URL and QUERYJUDGE_API_TOKEN in the MCP client environment.",
    "",
    "Claude Code (~/.claude.json):",
    example,
    "",
    "Cursor (~/.cursor/mcp.json):",
    example,
    "",
    "Codex (~/.codex/config.toml):",
    codexConfigExample(),
  ].join("\n");
}

/**
 * Reads and validates the MCP server configuration from environment variables.
 * Throws an Error containing copy-paste configuration examples for each agent
 * client when required values are missing or invalid.
 */
export function loadConfig(env: NodeJS.ProcessEnv): McpConfig {
  const rawBaseUrl = env.QUERYJUDGE_BASE_URL?.trim();
  const baseUrl = rawBaseUrl?.replace(/\/+$/, "");
  const token = env.QUERYJUDGE_API_TOKEN?.trim();
  const rawTimeout = env.QUERYJUDGE_TIMEOUT_MS;

  const problems: string[] = [];
  if (!baseUrl) {
    problems.push("QUERYJUDGE_BASE_URL is required (for example https://queryjudge.example.com)");
  }
  if (!token) {
    problems.push("QUERYJUDGE_API_TOKEN is required");
  } else if (!TOKEN_PATTERN.test(token)) {
    // Never echo the value: it is a secret and may contain injected content.
    problems.push(
      "QUERYJUDGE_API_TOKEN does not match the expected format (qj_ followed by 64 hex characters); regenerate it in Settings → API tokens",
    );
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (rawTimeout !== undefined) {
    const parsed = Number(rawTimeout.trim());
    if (
      rawTimeout.trim() === "" ||
      !/^\d+$/.test(rawTimeout.trim()) ||
      !Number.isSafeInteger(parsed) ||
      parsed <= 0
    ) {
      problems.push(
        `QUERYJUDGE_TIMEOUT_MS must be a positive integer (got "${rawTimeout}")`,
      );
    } else {
      timeoutMs = parsed;
    }
  }

  if (problems.length > 0) {
    throw new Error(configurationHelp(problems));
  }

  return { baseUrl: baseUrl!, token: token!, timeoutMs };
}
