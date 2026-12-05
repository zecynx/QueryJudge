import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { tenants } from "../src/db/schema";
import { createTestDb } from "./support/db";

const testDb = createTestDb();

beforeAll(async () => {
  await testDb.migrate();
});

describe("Database port", () => {
  it("returns one change count per unit-of-work statement", async () => {
    const results = await testDb.db.unitOfWork((tx) => [
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "a" }),
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "b" }),
    ]);
    expect(results).toEqual([{ changes: 1 }, { changes: 1 }]);
  });

  it("rolls back the whole unit of work when one statement fails", async () => {
    const id = crypto.randomUUID();
    await expect(
      testDb.db.unitOfWork((tx) => [
        tx.insert(tenants).values({ id, name: "first" }),
        tx.insert(tenants).values({ id, name: "duplicate" }),
      ]),
    ).rejects.toThrow();
    expect(await testDb.db.select().from(tenants).where(eq(tenants.id, id))).toHaveLength(0);
  });

  it("round-trips raw SQL through runSql/allSql", async () => {
    const id = crypto.randomUUID();
    const changed = await testDb.db.runSql(
      testDb.sql`UPDATE "tenants" SET "name" = 'raw' WHERE "id" = ${id}`,
    );
    expect(changed.changes).toBe(0); // no row yet
    await testDb.db.insert(tenants).values({ id, name: "x" });
    expect(
      (await testDb.db.runSql(testDb.sql`UPDATE "tenants" SET "name" = 'raw' WHERE "id" = ${id}`)).changes,
    ).toBe(1);
    expect(
      await testDb.db.allSql<{ name: string }>(testDb.sql`SELECT "name" FROM "tenants" WHERE "id" = ${id}`),
    ).toEqual([{ name: "raw" }]);
  });
});
