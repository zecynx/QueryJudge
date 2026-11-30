/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { memberships, queries, users } from "../src/db/schema";
import { DEMO_EMAIL, DEMO_PASSWORD, DEMO_USER_ID } from "../src/demo/constants";
import { DEMO_QUERIES } from "../src/demo/fixtures";
import { seedDemoBase } from "../src/demo/seed-base";
import type { Env } from "../src/env";
import { app } from "../src/index";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";

describe("demo seed base", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("seeds base data idempotently", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db);
    await seedDemoBase(db); // idempotent: wipe then re-insert

    const demoUser = await db.select().from(users).where(eq(users.id, DEMO_USER_ID));
    expect(demoUser).toHaveLength(1);
    expect(demoUser[0].email).toBe("demo@queryjudge.dev");

    const roles = (
      await db.select().from(memberships).where(eq(memberships.userId, DEMO_USER_ID))
    )
      .map((r) => r.role)
      .sort();
    expect(roles).toEqual(["arbitrator", "project_manager", "rater"]);
    expect(roles).not.toContain("tenant_admin");

    expect(await db.select().from(queries)).toHaveLength(DEMO_QUERIES.length);

    // Registration is closed by the seeded setup sentinel.
    const res = await app.request(
      `${BASE}/api/auth/register`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "x@x.com", name: "x", password: "password123" }),
      },
      env as Env,
    );
    expect(res.status).toBe(403);
  });

  it("demo account can log in via the real login endpoint", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db);
    const res = await app.request(
      `${BASE}/api/auth/login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
      },
      env as Env,
    );
    expect(res.status).toBe(200);
  });
});
