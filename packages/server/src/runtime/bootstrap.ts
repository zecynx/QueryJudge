import type { Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import {
  runHourlyRecovery,
  seedDemoData,
  type Database,
  type SessionStore,
} from "@queryjudge/core";
import { createSessionStore, ensureSessionSchema } from "../adapters/sessions";
import { startScheduler } from "../adapters/scheduler";
import { loadConfig, type ServerConfig } from "../config";
import { migrateDatabase, openDatabase } from "../db/sqlite";
import { createHttpApp } from "../http/app";
import { buildRuntime, type ServerRuntime } from "./services";

export interface RunningServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

/** Everything the server needs from a database, whatever its dialect. The
 *  opener owns both connection startup (migrate, session schema) and teardown. */
export interface OpenedDatabase {
  db: Database;
  sessions: SessionStore;
  close(): Promise<void>;
}

export type DatabaseOpener = (config: ServerConfig) => Promise<OpenedDatabase>;

/** Builds the runtime around an already-open database. Exposed as a parameter
 *  seam on `startServer` so startup-failure cleanup can be tested directly. */
export type RuntimeBuilder = (
  config: ServerConfig,
  db: Database,
  sessions: SessionStore,
) => ServerRuntime;

/** Default opener: the SQLite file store used when DATABASE_URL is unset. */
export async function openSqlite(config: ServerConfig): Promise<OpenedDatabase> {
  if (config.databaseUrl !== undefined) {
    console.warn(
      "DATABASE_URL is set but this is the SQLite entrypoint; ignoring it. Use the Postgres entrypoint (server-pg.mjs) to connect to Postgres.",
    );
  }

  const { raw, db } = openDatabase(config.databasePath);

  try {
    migrateDatabase(db, config.migrationsDir);
    ensureSessionSchema(raw);
  } catch (err) {
    raw.close();
    throw err;
  }

  return {
    db,
    sessions: createSessionStore(raw),
    async close() {
      raw.close();
    },
  };
}

export async function startServer(
  config: ServerConfig = loadConfig(),
  open: DatabaseOpener = openSqlite,
  build: RuntimeBuilder = buildRuntime,
): Promise<RunningServer> {
  const { db, sessions, close } = await open(config);

  let runtime: ServerRuntime;
  let server: ReturnType<typeof serve>;
  try {
    runtime = build(config, db, sessions);

    try {
      await runtime.recovery();
    } catch (err) {
      // Recovery is best-effort: a transient failure must not prevent the
      // server from accepting traffic.
      console.error("startup recovery failed", err);
    }

    const app = createHttpApp({
      services: runtime.services,
      staticDir: config.staticDir,
    });

    server = serve({
      fetch: app.fetch,
      port: config.port,
      hostname: config.host,
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      server.once("error", onError);
      server.once("listening", () => {
        server.off("error", onError);
        resolve();
      });
    });
  } catch (err) {
    // Any setup failure must release the handle exactly once; a leaked PG pool
    // keeps the event loop alive, turning a startup error into a hang.
    await close();
    throw err;
  }

  const scheduler = startScheduler({
    demoMode: config.demoMode,
    onHourlyRecovery: async () => {
      await runHourlyRecovery(runtime.services.db, new Date());
    },
    onDemoReset: async () => {
      await seedDemoData(runtime.services.db, runtime.services.passwords);
    },
  });

  const address = server.address();
  const port =
    address !== null && typeof address === "object"
      ? (address as AddressInfo).port
      : config.port;

  let closePromise: Promise<void> | undefined;

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close(): Promise<void> {
      closePromise ??= (async () => {
        scheduler.stop();
        // Keep-alive sockets from fetch/undici would otherwise hold
        // `server.close()` open until their idle timeout.
        (server as HttpServer).closeAllConnections?.();
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
        await runtime.queues.searchFetch.idle();
        await runtime.queues.llmAnnotate.idle();
        await close();
      })();
      return closePromise;
    },
  };
}
