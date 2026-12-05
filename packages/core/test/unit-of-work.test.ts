import { applyD1Migrations, env, createDb } from "./helpers";
import type { Env } from "./helpers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { tenants } from "../src/db/schema";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("unitOfWork", () => {
  it("returns one change count per statement", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    const results = await db.unitOfWork((tx) => [
      tx.insert(tenants).values({ id, name: "a" }),
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "b" }),
    ]);
    expect(results).toEqual([{ changes: 1 }, { changes: 1 }]);
  });

  it("rolls back every statement when one fails", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    await expect(
      db.unitOfWork((tx) => [
        tx.insert(tenants).values({ id, name: "first" }),
        tx.insert(tenants).values({ id, name: "duplicate" }),
      ]),
    ).rejects.toThrow();
    const rows = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(rows).toHaveLength(0);
  });
});
