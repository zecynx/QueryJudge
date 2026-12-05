import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { tenants } from "@queryjudge/core/db/schema";
import { migrateDatabase, openDatabase } from "../src/db/sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../core/drizzle");
let dir: string | undefined;

function tempDb() {
  dir = mkdtempSync(join(tmpdir(), "qj-db-"));
  return openDatabase(join(dir, "queryjudge.db"));
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("sqlite database port", () => {
  it("applies every core migration and lists none pending on rerun", () => {
    const { raw, db } = tempDb();
    migrateDatabase(db, MIGRATIONS);
    const applied = raw.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number };
    expect(applied.n).toBe(17);
    expect(() => migrateDatabase(db, MIGRATIONS)).not.toThrow();
    expect((raw.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number }).n).toBe(17);
    raw.close();
  });

  it("rolls back the whole unit of work on failure", async () => {
    const { raw, db } = tempDb();
    migrateDatabase(db, MIGRATIONS);
    const id = crypto.randomUUID();
    await expect(
      db.unitOfWork((tx) => [
        tx.insert(tenants).values({ id, name: "first" }),
        tx.insert(tenants).values({ id, name: "duplicate" }),
      ]),
    ).rejects.toThrow();
    expect(await db.select().from(tenants).where(eq(tenants.id, id))).toHaveLength(0);
    raw.close();
  });

  it("maps changes and raw sql through the port", async () => {
    const { raw, db } = tempDb();
    migrateDatabase(db, MIGRATIONS);
    const id = crypto.randomUUID();
    expect(
      (await db.runSql(sql`update "tenants" set "name" = 'x' where "id" = ${id}`)).changes,
    ).toBe(0);
    const results = await db.unitOfWork((tx) => [
      tx.insert(tenants).values({ id, name: "a" }),
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "b" }),
    ]);
    expect(results).toEqual([{ changes: 1 }, { changes: 1 }]);
    expect(
      (await db.runSql(sql`update "tenants" set "name" = 'x' where "id" = ${id}`)).changes,
    ).toBe(1);
    expect(
      await db.allSql<{ name: string }>(sql`select "name" from "tenants" where "id" = ${id}`),
    ).toEqual([{ name: "x" }]);
    raw.close();
  });
});
