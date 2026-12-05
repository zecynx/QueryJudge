export interface ServerConfig {
  port: number;
  host: string;
  databasePath: string;
  migrationsDir: string;
  staticDir: string;
  masterKey: string;
  credentialKey?: string;
  demoMode: boolean;
  demoResetToken?: string;
  scoringConcurrency: number;
  cookieSecure: boolean;
}

function positiveInteger(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

/** Port 0 asks the OS for an ephemeral port (used by tests and `serve`). */
function portNumber(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error("PORT must be a positive integer");
  }
  return parsed;
}

function optional(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: portNumber(env.PORT, 3000),
    host: env.HOST || "0.0.0.0",
    databasePath: env.DATABASE_PATH || "./data/queryjudge.db",
    migrationsDir: env.MIGRATIONS_DIR || "../core/drizzle",
    staticDir: env.STATIC_DIR || "../web/dist",
    masterKey: env.MASTER_KEY || "",
    credentialKey: optional(env.CREDENTIAL_KEY),
    demoMode: env.DEMO_MODE === "true",
    demoResetToken: optional(env.DEMO_RESET_TOKEN),
    scoringConcurrency: positiveInteger("SCORING_CONCURRENCY", env.SCORING_CONCURRENCY, 2),
    // Only the literal "false" disables Secure; anything else (including
    // unset) keeps the safe default for Cloudflare and TLS deployments.
    cookieSecure: env.COOKIE_SECURE !== "false",
  };
}
