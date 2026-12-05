import { sql } from "drizzle-orm";
import type { SQLWrapper } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import {
  attachDatabaseOps,
  type Database,
  type DatabaseOperations,
  type DrizzleDb,
} from "../../src/db/database";
import * as schema from "../../src/db/schema";
import { createTestD1, type TestD1Database } from "./d1";
import { applyD1Migrations, TEST_MIGRATIONS } from "./migrations";

export interface TestDb {
  env: { DB: TestD1Database };
  db: Database;
  sql: typeof sql;
  migrate(): Promise<void>;
}

export function createTestDb(): TestDb {
  const d1 = createTestD1();
  const db = drizzle(d1 as never, { schema }) as DrizzleD1Database<typeof schema>;

  const ops: DatabaseOperations = {
    async unitOfWork(build) {
      const statements = build(db as unknown as DrizzleDb);
      if (statements.length === 0) return [];
      const results = await db.batch(
        statements as unknown as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
      );
      return results.map((result) => ({ changes: result.meta.changes }));
    },
    async runSql(query: SQLWrapper) {
      const result = await db.run(query);
      return { changes: result.meta.changes };
    },
    async allSql<T = unknown>(query: SQLWrapper) {
      return (await db.all(query)) as T[];
    },
  };

  return {
    env: { DB: d1 },
    db: attachDatabaseOps(db as unknown as DrizzleDb, ops),
    sql,
    migrate: () => applyD1Migrations(d1, TEST_MIGRATIONS),
  };
}
