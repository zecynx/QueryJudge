import { formatPgUrlForLog, type ServerConfig } from "../config";
import {
  createPgSessionStore,
  ensurePgSessionSchema,
  migratePgDatabase,
  openPgDatabase,
} from "../db/postgres";
import type { OpenedDatabase } from "./bootstrap";

/** Opens the Postgres store: pool, migrations, session schema and store. */
export async function openPg(config: ServerConfig): Promise<OpenedDatabase> {
  if (config.databaseUrl === undefined) {
    throw new Error("DATABASE_URL is required for the Postgres entrypoint");
  }

  if (process.env.DATABASE_PATH !== undefined && process.env.DATABASE_PATH !== "") {
    // Only this path ignores DATABASE_PATH; the SQLite entrypoint still uses it.
    console.log("DATABASE_URL is set; DATABASE_PATH will be ignored");
  }

  const { pool, db } = openPgDatabase(config.databaseUrl, {
    poolSize: config.databasePoolSize,
  });

  // Idle clients can fail after startup (network partition, server restart).
  // Without a listener node-postgres rethrows the error as unhandled and the
  // process exits; log it and let the pool replace the client instead.
  pool.on("error", (err) => {
    console.error("postgres idle client error", err);
  });

  try {
    await migratePgDatabase(pool, config.pgMigrationsDir, {
      migrationsSchema: config.pgMigrationsSchema,
    });
    await ensurePgSessionSchema(pool);
  } catch (err) {
    await pool.end().catch(() => undefined);
    throw err;
  }

  console.log(`using postgres at ${formatPgUrlForLog(config.databaseUrl)}`);

  let closePromise: Promise<void> | undefined;

  return {
    db,
    sessions: createPgSessionStore(pool),
    close() {
      closePromise ??= (async () => {
        await pool.end();
        console.log("postgres pool closed");
      })();
      return closePromise;
    },
  };
}
