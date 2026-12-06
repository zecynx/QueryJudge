import type { BatchItem } from "drizzle-orm/batch";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { SQLWrapper } from "drizzle-orm";
import type * as schema from "./schema";

export type DrizzleDb = NodePgDatabase<typeof schema>;

/** Query-builder surface of the handle: everything except Drizzle's raw
 *  statement runner, which the port intentionally replaces with runSql/allSql. */
export type QueryDb = Omit<DrizzleDb, "execute">;

/** One statement in a batched write; the PG overlay swaps the dialect here. */
export type DatabaseBatch = BatchItem<"pg">;

export interface UnitOfWorkResult {
  changes: number;
}

export interface DatabaseOperations {
  unitOfWork(
    build: (tx: DrizzleDb) => readonly DatabaseBatch[],
  ): Promise<UnitOfWorkResult[]>;
  runSql(query: SQLWrapper): Promise<{ changes: number }>;
  allSql<T = unknown>(query: SQLWrapper): Promise<T[]>;
}

export type Database = QueryDb & DatabaseOperations;

/** Attaches the dialect-neutral database operations to a Drizzle handle. */
export function attachDatabaseOps(
  db: DrizzleDb,
  ops: DatabaseOperations,
): Database {
  return Object.assign(db, ops) as Database;
}
