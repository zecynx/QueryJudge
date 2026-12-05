import type { D1Database } from "@miniflare/d1";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface JournalEntry {
  idx: number;
  tag: string;
}

export interface TestMigration {
  name: string;
  queries: string[];
}

const drizzleDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../drizzle",
);

const journal = JSON.parse(
  readFileSync(join(drizzleDir, "meta", "_journal.json"), "utf8"),
) as { entries: JournalEntry[] };

/** drizzle-kit migrations in journal order, split at statement breakpoints. */
export const TEST_MIGRATIONS: TestMigration[] = [...journal.entries]
  .sort((a, b) => a.idx - b.idx)
  .map((entry) => {
    const sql = readFileSync(join(drizzleDir, `${entry.tag}.sql`), "utf8");
    const queries = sql
      .split("--> statement-breakpoint")
      .map((query) => query.trim())
      .filter((query) => query.length > 0);
    return { name: entry.tag, queries };
  });

/**
 * Applies pending drizzle migrations to a D1 database the same way the
 * Cloudflare test pool does: one atomic batch per migration that ends with the
 * bookkeeping insert.
 */
export async function applyD1Migrations(
  db: D1Database,
  migrations: TestMigration[] = TEST_MIGRATIONS,
  table = "d1_migrations",
): Promise<void> {
  await db.exec(
    `CREATE TABLE IF NOT EXISTS "${table}" (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  );

  const applied = await db.prepare(`SELECT name FROM "${table}"`).all<{ name: string }>();
  const appliedNames = new Set((applied.results ?? []).map((row) => row.name));

  for (const migration of migrations) {
    if (appliedNames.has(migration.name)) continue;
    const statements = migration.queries.map((query) => db.prepare(query));
    statements.push(
      db
        .prepare(`INSERT INTO "${table}" (name) VALUES (?)`)
        .bind(migration.name),
    );
    await db.batch(statements);
  }
}
