import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle as sqliteDrizzle } from "drizzle-orm/better-sqlite3";
import { migrate as sqliteMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { drizzle as pgDrizzle } from "drizzle-orm/node-postgres";
import { migrate as pgMigrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { memberships, users } from "@queryjudge/core/db/schema";

// Type-only assertions (erased at runtime). These guard the PG overlay's
// literal unions; Task 4's tsconfig.pg.json will typecheck them against
// .build/core-pg, while today's server tsconfig resolves the SQLite schema.
type PgMembershipRole = (typeof memberships.$inferInsert)["role"];
const pgValidRole: PgMembershipRole = "rater";
// @ts-expect-error an unknown membership role must not be accepted
const pgInvalidRole: PgMembershipRole = "not_a_role";

type PgUserStatus = (typeof users.$inferInsert)["status"];
const pgValidUserStatus: PgUserStatus = "active";
// @ts-expect-error an unknown user status must not be accepted
const pgInvalidUserStatus: PgUserStatus = "not_a_status";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");

const PG_URL = process.env.PG_TEST_URL;
if (!PG_URL) {
  throw new Error("PG_TEST_URL is required for the PG schema drift test");
}

const schema = `drift_${randomUUID().replaceAll("-", "")}`;

// These are the tables each dialect keeps for itself; they are not part of
// the application schema.
const INTERNAL_TABLES = new Set(["__drizzle_migrations", "sessions"]);

let admin: Client;
let pool: Pool;
let sqlite: Database.Database;

beforeAll(async () => {
  admin = new Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${quoteIdent(schema)}`);

  pool = new Pool({
    connectionString: PG_URL,
    options: `-c search_path=${schema}`,
  });
  await pgMigrate(pgDrizzle(pool), {
    migrationsFolder: join(ROOT, "packages/core/drizzle-pg"),
    migrationsSchema: schema,
  });

  sqlite = new Database(":memory:");
  sqliteMigrate(sqliteDrizzle(sqlite), {
    migrationsFolder: join(ROOT, "packages/core/drizzle"),
  });
});

afterAll(async () => {
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`);
  }
  if (pool) await pool.end();
  if (admin) await admin.end();
  sqlite?.close();
});

describe("postgres and sqlite migrated catalogs", () => {
  it("have the same tables", async () => {
    const pgTables = (await listPgTables()).sort();
    const sqliteTables = listSqliteTables();

    expect(pgTables).toEqual(sqliteTables);
    expect(pgTables).toHaveLength(28);
  });

  it("have the same columns, types, nullability, defaults, and primary keys", async () => {
    const pgPk = await pgPrimaryKeys();
    const sqlitePk = sqlitePrimaryKeys();
    const pgColumns = await pgColumnsByTable();
    const sqliteColumns = sqliteColumnsByTable();

    for (const table of listSqliteTables()) {
      expect(pgColumns.get(table), `postgres columns for ${table}`).toBeDefined();
      // Column order is not compared: SQLite added later columns with ALTER
      // TABLE (at the end) while the PG schema is created in source order.
      expect(columnShapes(pgColumns.get(table)!), `columns for ${table}`).toEqual(
        columnShapes(sqliteColumns.get(table)!),
      );
      expect(pgPk.get(table) ?? [], `primary key for ${table}`).toEqual(
        sqlitePk.get(table) ?? [],
      );
    }
  });

  it("use the C collation for every postgres text column", async () => {
    const result = await admin.query<{
      table_name: string;
      column_name: string;
      collation_name: string | null;
    }>(
      `select table_name, column_name, collation_name
         from information_schema.columns
        where table_schema = $1 and data_type = 'text'
        order by table_name, column_name`,
      [schema],
    );

    const textColumns = result.rows.filter(
      (row) => !INTERNAL_TABLES.has(row.table_name),
    );
    expect(textColumns).toHaveLength(172);
    for (const row of textColumns) {
      expect(
        row.collation_name,
        `${row.table_name}.${row.column_name}`,
      ).toBe("C");
    }
  });

  it("have the same unique indexes", async () => {
    expect(await pgUniqueIndexes()).toEqual(sqliteUniqueIndexes());
  });

  it("have the same non-unique indexes", async () => {
    expect(await pgNonUniqueIndexes()).toEqual(sqliteNonUniqueIndexes());
  });

  it("keeps the memberships expression unique index", async () => {
    const pgIndex = await admin.query<{ indexdef: string }>(
      `select indexdef
         from pg_indexes
        where schemaname = $1
          and tablename = 'memberships'
          and indexname = 'memberships_user_id_role_project_id_unique'`,
      [schema],
    );

    expect(pgIndex.rows).toHaveLength(1);
    const pgDefinition = pgIndex.rows[0]!.indexdef;
    expect(pgDefinition).toContain("COALESCE");
    expect(pgDefinition).toContain("user_id");
    expect(pgDefinition).toContain("role");
    expect(pgDefinition).toContain("project_id");

    const sqliteIndex = sqlite
      .prepare(
        `select sql from sqlite_master
          where type = 'index'
            and name = 'memberships_user_id_role_project_id_unique'`,
      )
      .get() as { sql: string } | undefined;
    expect(sqliteIndex?.sql).toContain("project_id");
  });

  it("have the same foreign keys", async () => {
    expect(await pgForeignKeys()).toEqual(sqliteForeignKeys());
  });
});

function quoteIdent(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

async function listPgTables(): Promise<string[]> {
  const result = await admin.query<{ table_name: string }>(
    `select table_name
       from information_schema.tables
      where table_schema = $1 and table_type = 'BASE TABLE'
      order by table_name`,
    [schema],
  );
  return result.rows
    .map((row) => row.table_name)
    .filter((name) => !INTERNAL_TABLES.has(name));
}

function listSqliteTables(): string[] {
  const rows = sqlite
    .prepare(
      `select name from sqlite_master
        where type = 'table' and name not like 'sqlite_%'
        order by name`,
    )
    .all() as { name: string }[];
  return rows.map((row) => row.name).filter((name) => !INTERNAL_TABLES.has(name));
}

type ColumnInfo = {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
};

async function pgColumnsByTable(): Promise<Map<string, ColumnInfo[]>> {
  const result = await admin.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: "YES" | "NO";
    column_default: string | null;
  }>(
    `select table_name, column_name, data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = $1
      order by table_name, ordinal_position`,
    [schema],
  );

  const byTable = new Map<string, ColumnInfo[]>();
  for (const row of result.rows) {
    if (INTERNAL_TABLES.has(row.table_name)) continue;
    const columns = byTable.get(row.table_name) ?? [];
    columns.push({
      name: row.column_name,
      type: pgTypeToSqlite(row.data_type),
      notNull: row.is_nullable === "NO",
      defaultValue: normalizeDefault(row.column_default),
    });
    byTable.set(row.table_name, columns);
  }
  return byTable;
}

function sqliteColumnsByTable(): Map<string, ColumnInfo[]> {
  const byTable = new Map<string, ColumnInfo[]>();
  for (const table of listSqliteTables()) {
    const rows = sqlite
      .prepare(`pragma table_info(${JSON.stringify(table)})`)
      .all() as {
      name: string;
      type: string;
      notnull: 0 | 1;
      dflt_value: string | null;
    }[];
    byTable.set(
      table,
      rows.map((row) => ({
        name: row.name,
        type: row.type.toUpperCase(),
        notNull: row.notnull === 1,
        defaultValue: normalizeDefault(row.dflt_value),
      })),
    );
  }
  return byTable;
}

function columnShapes(columns: ColumnInfo[]): string[] {
  return columns
    .map(
      (column) =>
        `${column.name}|${column.type}|${column.notNull ? "not null" : "null"}|${column.defaultValue ?? ""}`,
    )
    .sort();
}

function pgTypeToSqlite(dataType: string): string {
  switch (dataType) {
    case "text":
      return "TEXT";
    case "integer":
      return "INTEGER";
    case "double precision":
      return "REAL";
    case "timestamp with time zone":
      return "INTEGER";
    default:
      throw new Error(`unmapped postgres type: ${dataType}`);
  }
}

async function pgPrimaryKeys(): Promise<Map<string, string[]>> {
  const result = await admin.query<{
    table_name: string;
    column_name: string;
    ord: number;
  }>(
    `select rel.relname as table_name, a.attname as column_name, k.ord
       from pg_constraint con
       join pg_class rel on rel.oid = con.conrelid
       join pg_namespace ns on ns.oid = rel.relnamespace
       cross join lateral unnest(con.conkey) with ordinality as k(attnum, ord)
       join pg_attribute a on a.attrelid = rel.oid and a.attnum = k.attnum
      where ns.nspname = $1 and con.contype = 'p'
      order by rel.relname, k.ord`,
    [schema],
  );

  const byTable = new Map<string, string[]>();
  for (const row of result.rows) {
    if (INTERNAL_TABLES.has(row.table_name)) continue;
    const columns = byTable.get(row.table_name) ?? [];
    columns.push(row.column_name);
    byTable.set(row.table_name, columns);
  }
  return byTable;
}

function sqlitePrimaryKeys(): Map<string, string[]> {
  const byTable = new Map<string, string[]>();
  for (const table of listSqliteTables()) {
    const rows = sqlite
      .prepare(`pragma table_info(${JSON.stringify(table)})`)
      .all() as { name: string; pk: number }[];
    byTable.set(
      table,
      rows
        .filter((row) => row.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((row) => row.name),
    );
  }
  return byTable;
}

// Named unique indexes (including drizzle's column-level `.unique()` names)
// must match by name and column order. Postgres column-constraint names and
// SQLite CREATE UNIQUE INDEX names are both stable and equal; primary-key
// auto-indexes are compared separately by column order because their
// generated names differ per dialect. Index expressions contribute no real
// column, so only the table columns they mention are compared (the
// memberships expression is deliberately COALESCE in PG and CASE in SQLite).
async function pgUniqueIndexes(): Promise<string[]> {
  const result = await admin.query<{
    table_name: string;
    index_name: string;
    columns: string[];
  }>(
    `select rel.relname as table_name,
            idx.relname as index_name,
            array_remove(array_agg(a.attname::text order by k.ord), null) as columns
       from pg_index ix
       join pg_class idx on idx.oid = ix.indexrelid
       join pg_class rel on rel.oid = ix.indrelid
       join pg_namespace ns on ns.oid = rel.relnamespace
       cross join lateral unnest(ix.indkey) with ordinality as k(attnum, ord)
       left join pg_attribute a on a.attrelid = rel.oid and a.attnum = k.attnum
      where ns.nspname = $1 and ix.indisunique and not ix.indisprimary
      group by rel.relname, idx.relname
      order by rel.relname, idx.relname`,
    [schema],
  );

  return result.rows
    .filter((row) => !INTERNAL_TABLES.has(row.table_name))
    .map(
      (row) => `${row.table_name}|${row.index_name}|${row.columns.join(",")}`,
    );
}

function sqliteUniqueIndexes(): string[] {
  const entries: string[] = [];
  for (const table of listSqliteTables()) {
    const indexes = sqlite
      .prepare(`pragma index_list(${JSON.stringify(table)})`)
      .all() as { name: string; unique: 0 | 1; origin: string }[];

    for (const index of indexes) {
      if (index.unique !== 1 || index.origin === "pk") continue;
      const columns = (
        sqlite
          .prepare(`pragma index_info(${JSON.stringify(index.name)})`)
          .all() as { seqno: number; cid: number; name: string | null }[]
      )
        .filter((column) => column.cid >= 0)
        .sort((a, b) => a.seqno - b.seqno)
        .map((column) => column.name);

      entries.push(`${table}|${index.name}|${columns.join(",")}`);
    }
  }
  return entries.sort();
}

async function pgNonUniqueIndexes(): Promise<string[]> {
  const result = await admin.query<{
    table_name: string;
    index_name: string;
    columns: string[];
  }>(
    `select rel.relname as table_name,
            idx.relname as index_name,
            array_agg(a.attname::text order by k.ord) as columns
       from pg_index ix
       join pg_class idx on idx.oid = ix.indexrelid
       join pg_class rel on rel.oid = ix.indrelid
       join pg_namespace ns on ns.oid = rel.relnamespace
       cross join lateral unnest(ix.indkey) with ordinality as k(attnum, ord)
       join pg_attribute a on a.attrelid = rel.oid and a.attnum = k.attnum
      where ns.nspname = $1 and not ix.indisunique
      group by rel.relname, idx.relname
      order by rel.relname, idx.relname`,
    [schema],
  );

  return result.rows
    .filter((row) => !INTERNAL_TABLES.has(row.table_name))
    .map(
      (row) => `${row.table_name}|${row.index_name}|${row.columns.join(",")}`,
    );
}

function sqliteNonUniqueIndexes(): string[] {
  const entries: string[] = [];
  for (const table of listSqliteTables()) {
    const indexes = sqlite
      .prepare(`pragma index_list(${JSON.stringify(table)})`)
      .all() as { name: string; unique: 0 | 1; origin: string }[];

    for (const index of indexes) {
      if (index.unique !== 0 || index.origin !== "c") continue;
      const columns = (
        sqlite
          .prepare(`pragma index_info(${JSON.stringify(index.name)})`)
          .all() as { seqno: number; cid: number; name: string | null }[]
      )
        .sort((a, b) => a.seqno - b.seqno)
        .map((column) => column.name);

      entries.push(`${table}|${index.name}|${columns.join(",")}`);
    }
  }
  return entries.sort();
}

async function pgForeignKeys(): Promise<string[]> {
  const result = await admin.query<{
    table_name: string;
    column_name: string;
    ref_table: string;
    ref_column: string;
  }>(
    `select rel.relname as table_name,
            a.attname as column_name,
            frel.relname as ref_table,
            fa.attname as ref_column
       from pg_constraint con
       join pg_class rel on rel.oid = con.conrelid
       join pg_namespace ns on ns.oid = rel.relnamespace
       join pg_class frel on frel.oid = con.confrelid
       cross join lateral unnest(con.conkey, con.confkey)
         with ordinality as k(attnum, fattnum, ord)
       join pg_attribute a on a.attrelid = rel.oid and a.attnum = k.attnum
       join pg_attribute fa on fa.attrelid = frel.oid and fa.attnum = k.fattnum
      where ns.nspname = $1 and con.contype = 'f'
      order by rel.relname, k.ord`,
    [schema],
  );

  return result.rows
    .filter((row) => !INTERNAL_TABLES.has(row.table_name))
    .map(
      (row) =>
        `${row.table_name}|${row.column_name}|${row.ref_table}|${row.ref_column}`,
    )
    .sort();
}

function sqliteForeignKeys(): string[] {
  const entries: string[] = [];
  for (const table of listSqliteTables()) {
    const rows = sqlite
      .prepare(`pragma foreign_key_list(${JSON.stringify(table)})`)
      .all() as {
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string;
    }[];

    const grouped = new Map<number, typeof rows>();
    for (const row of rows) {
      const group = grouped.get(row.id) ?? [];
      group.push(row);
      grouped.set(row.id, group);
    }

    for (const group of grouped.values()) {
      for (const row of group.sort((a, b) => a.seq - b.seq)) {
        entries.push(`${table}|${row.from}|${row.table}|${row.to}`);
      }
    }
  }
  return entries.sort();
}

// Defaults are compared semantically: cast annotations and redundant
// parentheses are irrelevant, and both `now()` (Postgres) and `unixepoch()`
// (SQLite) mean "the timestamp default".
function normalizeDefault(value: string | null): string | null {
  if (value === null) return null;

  let normalized = value.trim();
  normalized = normalized.replace(/::[a-zA-Z_]+(?:\([0-9, ]*\))?(?:\[\])?/g, "");
  normalized = stripOuterParens(normalized.trim());
  normalized = stripOuterParens(normalized);

  if (/^(?:now|unixepoch)\(\)$/i.test(normalized)) return "<ts>";
  return normalized;
}

function stripOuterParens(value: string): string {
  if (!value.startsWith("(") || !value.endsWith(")")) return value;

  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "(") depth += 1;
    if (value[index] === ")") {
      depth -= 1;
      if (depth === 0 && index < value.length - 1) return value;
    }
  }
  return value.slice(1, -1).trim();
}
