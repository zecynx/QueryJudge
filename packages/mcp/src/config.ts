export interface McpConfig {
  baseUrl: string;
  token: string;
  timeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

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
    "Codex (~/.codex/config.json):",
    example,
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
