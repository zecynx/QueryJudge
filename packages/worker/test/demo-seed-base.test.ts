/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { memberships, queries, raterQualifications, users } from "../src/db/schema";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_USER_ID,
  DEMO_PASSWORD,
  DEMO_RATER_EMAIL,
  DEMO_RATER_USER_ID,
} from "../src/demo/constants";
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

  it("seeds two loginable demo accounts with split roles, idempotently", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db);
    await seedDemoBase(db); // idempotent: wipe then re-insert

    const raterUser = await db.select().from(users).where(eq(users.id, DEMO_RATER_USER_ID));
    expect(raterUser).toHaveLength(1);
    expect(raterUser[0].email).toBe("demo-rater@queryjudge.dev");

    const adminUser = await db.select().from(users).where(eq(users.id, DEMO_ADMIN_USER_ID));
    expect(adminUser).toHaveLength(1);
    expect(adminUser[0].email).toBe("demo-admin@queryjudge.dev");

    // The pre-split shared account is gone.
    expect(await db.select().from(users).where(eq(users.id, "demo-user"))).toHaveLength(0);

    const raterRoles = (
      await db.select().from(memberships).where(eq(memberships.userId, DEMO_RATER_USER_ID))
    ).map((r) => r.role);
    expect(raterRoles).toEqual(["rater"]);

    const adminRoles = (
      await db.select().from(memberships).where(eq(memberships.userId, DEMO_ADMIN_USER_ID))
    )
      .map((r) => r.role)
      .sort();
    expect(adminRoles).toEqual(["arbitrator", "project_manager"]);

    // Only the rater account is pre-qualified for the rating desk.
    const quals = await db
      .select()
      .from(raterQualifications)
      .where(eq(raterQualifications.userId, DEMO_RATER_USER_ID));
    expect(quals).toHaveLength(1);
    expect(quals[0].status).toBe("qualified");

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

  it("both demo accounts can log in via the real login endpoint", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db);
    for (const email of [DEMO_RATER_EMAIL, DEMO_ADMIN_EMAIL]) {
      const res = await app.request(
        `${BASE}/api/auth/login`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password: DEMO_PASSWORD }),
        },
        env as Env,
      );
      expect(res.status, email).toBe(200);
    }
  });
});
