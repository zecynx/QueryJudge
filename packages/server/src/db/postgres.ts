import type { SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { PgTable } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import {
  attachDatabaseOps,
  type Database,
  type DatabaseOperations,
  type DrizzleDb,
  type SessionStore,
  type UnitOfWorkResult,
} from "@queryjudge/core";
import * as schema from "@queryjudge/core/db/schema";

export interface PgDatabase {
  pool: Pool;
  db: Database;
}

/** Fixed key for the cross-process migration mutex. Any two instances that
 *  share a database also share this key, so migrations never race. */
const MIGRATION_LOCK_KEY = 0x514a5047; // "QJPG"

/** SERIALIZABLE transactions may be aborted by Postgres with these SQLSTATEs;
 *  the whole operation is safe to replay. */
const RETRYABLE_PG_CODES = new Set(["40001", "40P01"]);

/** Maximum attempts for one logical operation. Serialization failures can
 *  reoccur at COMMIT, so the budget is large enough for the hot-row contention
 *  this server is designed around (the 25-way token-cap case needs more than
 *  three attempts once the pool is warm). */
const MAX_ATTEMPTS = 6;

/** Base delay before replaying a serialization failure. A jittered pause keeps
 *  concurrent retries from colliding again in lockstep. */
const RETRY_BASE_DELAY_MS = 5;

const SESSION_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  token text PRIMARY KEY,
  data text NOT NULL,
  expires_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
`;

const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

// The SQLite build of the port types the schema as SQLite tables; the PG
// build (tsconfig.pg / vitest.pg) types it as PgTable. The cast keeps both
// builds compiling without changing the runtime value.
const pgSchema = schema as unknown as Record<string, PgTable>;

/** True when `err` (or any error in its cause chain) is a serialization
 *  failure or deadlock, i.e. a transaction Postgres expects to be retried. */
export function isRetryablePgError(err: unknown): boolean {
  let current: unknown = err;
  while (current instanceof Error) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && RETRYABLE_PG_CODES.has(code)) return true;
    current = current.cause;
  }
  return false;
}

/** Runs `operation` up to MAX_ATTEMPTS times, replaying it from scratch on a
 *  serialization failure. The caller must build the transaction inside the
 *  operation so every attempt gets a fresh transaction and fresh statements. */
async function withSerializableRetry<T>(
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || !isRetryablePgError(err)) throw err;
      const jitter = 0.5 + Math.random();
      const delay = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1) * jitter;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export function openPgDatabase(
  url: string,
  opts: { poolSize: number },
): PgDatabase {
  const pool = new Pool({
    connectionString: url,
    max: opts.poolSize,
    // Fail fast when Postgres is unreachable instead of hanging startup on a
    // blackholed connection. Retry semantics are unchanged.
    connectionTimeoutMillis: 10_000,
  });
  const orm = drizzle(pool, { schema: pgSchema });

  const ops: DatabaseOperations = {
    async unitOfWork(build) {
      // Every write runs SERIALIZABLE: the dialect's conditional INSERT …
      // SELECT / guarded UPDATE statements rely on predicate-level conflict
      // detection, which READ COMMITTED does not provide. Re-invoking `build`
      // inside the retry callback gives each attempt a fresh transaction.
      return withSerializableRetry(async () =>
        orm.transaction(
          async (tx) => {
            const statements = build(tx as unknown as DrizzleDb);
            const results: UnitOfWorkResult[] = [];
            for (const statement of statements) {
              const result = (await statement) as unknown as {
                rowCount: number | null;
              };
              // node-postgres reports null when a statement has no affected
              // row count; the port contract is always a number.
              results.push({ changes: result.rowCount ?? 0 });
            }
            return results;
          },
          { isolationLevel: "serializable" },
        ),
      );
    },

    async runSql(query) {
      const result = await withSerializableRetry(() =>
        orm.transaction((tx) => tx.execute(query), {
          isolationLevel: "serializable",
        }),
      );
      return { changes: result.rowCount ?? 0 };
    },

    async allSql<T = unknown>(query: SQLWrapper) {
      // Reads stay on the default isolation level and are never retried.
      const result = await orm.execute(query);
      return result.rows as unknown as T[];
    },
  };

  return {
    pool,
    db: attachDatabaseOps(orm as unknown as DrizzleDb, ops),
  };
}

/** Applies PG migrations on a dedicated connection under a process-wide
 *  advisory lock, so two starting servers cannot race the same database.
 *  The lock is released (and the connection returned) even on failure. */
export async function migratePgDatabase(
  pool: Pool,
  dir: string,
  opts?: { migrationsSchema?: string },
): Promise<void> {
  const client = await pool.connect();
  let locked = false;

  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    locked = true;
    await migrate(drizzle(client, { schema: pgSchema }), {
      migrationsFolder: dir,
      migrationsSchema: opts?.migrationsSchema,
    });
  } finally {
    try {
      if (locked) {
        await client.query("SELECT pg_advisory_unlock($1)", [
          MIGRATION_LOCK_KEY,
        ]);
      }
    } finally {
      client.release();
    }
  }
}

export async function ensurePgSessionSchema(pool: Pool): Promise<void> {
  await pool.query(SESSION_SCHEMA);
}

interface SessionRow {
  data: string;
  expires_at: string | number;
}

export function createPgSessionStore(
  pool: Pool,
  opts?: { now?: () => number },
): SessionStore {
  const now = opts?.now ?? Date.now;

  return {
    async get(key) {
      const result = await pool.query<SessionRow>(
        "SELECT data, expires_at FROM sessions WHERE token = $1",
        [key],
      );
      const row = result.rows[0];
      if (row === undefined) return null;
      // bigint arrives as a string from node-postgres; compare numerically.
      if (Number(row.expires_at) <= now()) {
        // Conditional cleanup: only delete the row we observed as expired. A
        // concurrent put() refresh between the SELECT and this DELETE raises
        // expires_at, so the guard leaves the refreshed session intact instead
        // of logging the user out.
        await pool.query(
          "DELETE FROM sessions WHERE token = $1 AND expires_at <= $2",
          [key, row.expires_at],
        );
        return null;
      }
      return row.data;
    },

    async put(key, value, options) {
      const at = now();
      const ttlSeconds = options?.expirationTtl ?? DEFAULT_SESSION_TTL_SECONDS;
      await pool.query(
        `INSERT INTO sessions (token, data, expires_at, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (token) DO UPDATE SET
           data = EXCLUDED.data,
           expires_at = EXCLUDED.expires_at,
           updated_at = EXCLUDED.updated_at`,
        [key, value, at + ttlSeconds * 1000, at],
      );
    },

    async delete(key) {
      await pool.query("DELETE FROM sessions WHERE token = $1", [key]);
    },
  };
}
