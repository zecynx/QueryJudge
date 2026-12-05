/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { memberships, tenants, users } from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { app } from "../src/index";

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

const BASE = "http://example.com";

async function register(email: string, name: string): Promise<Response> {
  return app.request(
    `${BASE}/api/auth/register`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name, password: "password123" }),
    },
    env as Env,
  );
}

describe("concurrent first registration", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("allows exactly one tenant, user, and admin for different-email races", async () => {
    const responses = await Promise.all([
      register("first@example.com", "First"),
      register("second@example.com", "Second"),
    ]);

    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);

    const db = createDb(env as Env);
    expect(await db.select().from(tenants)).toHaveLength(1);
    expect(await db.select().from(users)).toHaveLength(1);
    const adminRows = await db.select().from(memberships);
    expect(adminRows).toHaveLength(1);
    expect(adminRows[0]).toMatchObject({ role: "tenant_admin", projectId: null });
  });
});
