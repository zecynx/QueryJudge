import type { SQLWrapper } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import {
  attachDatabaseOps,
  type Database,
  type DatabaseOperations,
  type DrizzleDb,
} from "@queryjudge/core/db/database";
import * as schema from "@queryjudge/core/db/schema";
import type { Env } from "../env";

export type { Database, DrizzleDb } from "@queryjudge/core/db/database";

export function createDb(env: Env): Database {
  const db = drizzle(env.DB, { schema }) as DrizzleD1Database<typeof schema>;

  const ops: DatabaseOperations = {
    async unitOfWork(build) {
      const statements = build(db as unknown as DrizzleDb);
      if (statements.length === 0) return [];
      const results = await db.batch(
        statements as unknown as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
      );
      return results.map((result) => ({ changes: result.meta.changes }));
    },
    async runSql(query) {
      const result = await db.run(query);
      return { changes: result.meta.changes };
    },
    async allSql<T = unknown>(query: SQLWrapper) {
      return (await db.all(query)) as T[];
    },
  };

  return attachDatabaseOps(db as unknown as DrizzleDb, ops);
}
