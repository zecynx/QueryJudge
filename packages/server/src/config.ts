export interface ServerConfig {
  port: number;
  host: string;
  databasePath: string;
  migrationsDir: string;
  /** When set, the server talks to Postgres instead of SQLite. */
  databaseUrl?: string;
  /** Maximum pooled PG connections. Ignored by the SQLite build. */
  databasePoolSize: number;
  /** Directory holding the Postgres drizzle migrations. */
  pgMigrationsDir: string;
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

/** Startup-log form of a database URL: scheme, host, port and database only.
 *  Credentials and query parameters are dropped so secrets never reach logs. */
export function formatPgUrlForLog(url: string): string {
  const parsed = new URL(url);
  const port = parsed.port === "" ? "" : `:${parsed.port}`;
  return `${parsed.protocol}//${parsed.hostname}${port}${parsed.pathname}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const databaseUrl = optional(env.DATABASE_URL);
  if (databaseUrl !== undefined && optional(env.DATABASE_PATH) !== undefined) {
    // One line, no credentials: operators need to know which store wins.
    console.log("DATABASE_URL is set; DATABASE_PATH will be ignored");
  }

  return {
    port: portNumber(env.PORT, 3000),
    host: env.HOST || "0.0.0.0",
    databasePath: env.DATABASE_PATH || "./data/queryjudge.db",
    migrationsDir: env.MIGRATIONS_DIR || "../core/drizzle",
    databaseUrl,
    databasePoolSize: positiveInteger("DATABASE_POOL_SIZE", env.DATABASE_POOL_SIZE, 10),
    pgMigrationsDir: env.PG_MIGRATIONS_DIR || "../core/drizzle-pg",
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
