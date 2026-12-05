import SqliteDatabase from "better-sqlite3";
import {
  D1Database,
  D1DatabaseAPI,
  D1PreparedStatement,
} from "@miniflare/d1";

export type TestD1Database = InstanceType<typeof D1Database>;

interface D1ResultLike {
  results?: unknown[];
  meta?: Record<string, unknown>;
}

/** The D1 binding exposes `_send` at runtime; keep the structural shape here
 *  because the published type declarations mark it private. */
interface D1DatabaseInternals {
  binding: { db: SqliteDatabase.Database };
  _send(
    endpoint: string,
    query: string,
    params: unknown[],
  ): Promise<D1ResultLike>;
}

/**
 * @miniflare/d1 is a pragmatic D1-over-better-sqlite3 adapter, but it differs
 * from the workerd implementation the suite was written against in two ways
 * that the application code legitimately relies on:
 *
 * 1. `raw()` maps result-object keys, so queries that select duplicate column
 *    names (Drizzle's `select({ round, project })`) lose columns. Drizzle's D1
 *    driver reads positional `raw()` rows, so reimplement it with
 *    better-sqlite3's native raw mode.
 * 2. `run()` refuses statements that return rows, and driver errors are
 *    flattened to `D1_ERROR`. The real binding returns rows from `run()` and
 *    surfaces the underlying SQLite message (routes map `UNIQUE constraint
 *    failed` to 409).
 */
D1PreparedStatement.prototype.raw = async function raw(this: {
  statement: string;
  database: D1DatabaseInternals;
  params: unknown[];
}): Promise<unknown[][]> {
  const sqlite = this.database.binding.db;
  const statement = sqlite.prepare(this.statement);
  const values = (
    this.params.length > 0
      ? statement.raw().all(...this.params)
      : statement.raw().all()
  ) as unknown[][];
  return values.map((row) =>
    row.map((value: unknown) =>
      value instanceof Buffer ? Array.from(value) : value,
    ),
  );
} as typeof D1PreparedStatement.prototype.raw;

const originalRun = D1PreparedStatement.prototype.run;
D1PreparedStatement.prototype.run = async function run(this: {
  statement: string;
  database: D1DatabaseInternals;
  all(): Promise<D1ResultLike>;
}): Promise<unknown> {
  const statement = this.database.binding.db.prepare(this.statement);
  if (statement.reader) {
    return this.all();
  }
  return originalRun.call(this);
} as typeof D1PreparedStatement.prototype.run;

const prototypeInternals = D1Database.prototype as unknown as {
  _send: D1DatabaseInternals["_send"];
};
const originalSend = prototypeInternals._send;
prototypeInternals._send = async function send(
  this: D1DatabaseInternals,
  endpoint: string,
  query: string,
  params: unknown[],
): Promise<D1ResultLike> {
  try {
    return await originalSend.call(this, endpoint, query, params);
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    const raw =
      cause instanceof Error
        ? cause.message
        : error instanceof Error
          ? error.message
          : String(error);
    const message = raw
      .replace(/^Error:\s*/, "")
      .replace(/^SqliteError:\s*/, "");
    throw new Error(message, { cause });
  }
};

export function createTestD1(): TestD1Database {
  const raw = new SqliteDatabase(":memory:");
  raw.pragma("foreign_keys = ON");
  return new D1Database(new D1DatabaseAPI(raw as never)) as TestD1Database;
}
