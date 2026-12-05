/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { tenants } from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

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
