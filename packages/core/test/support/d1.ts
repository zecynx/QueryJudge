import Database from "better-sqlite3";
import { D1Database, D1DatabaseAPI } from "@miniflare/d1";

export type TestD1Database = InstanceType<typeof D1Database>;

export function createTestD1(): TestD1Database {
  const raw = new Database(":memory:");
  raw.pragma("foreign_keys = ON");
  return new D1Database(new D1DatabaseAPI(raw as never)) as TestD1Database;
}
