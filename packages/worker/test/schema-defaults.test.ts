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

describe("created_at defaults", () => {
  it("fills created_at when the insert omits it", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    await db.insert(tenants).values({ id, name: "clock" });
    const [row] = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(row.createdAt).toBeInstanceOf(Date);
    expect(Math.abs(Date.now() - row.createdAt.getTime())).toBeLessThan(60_000);
  });

  it("keeps an explicit created_at", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    const stamp = new Date("2025-01-02T03:04:05Z");
    await db.insert(tenants).values({ id, name: "explicit", createdAt: stamp });
    const [row] = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(row.createdAt.getTime()).toBe(stamp.getTime());
  });
});
