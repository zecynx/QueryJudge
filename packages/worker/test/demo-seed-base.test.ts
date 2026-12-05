/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { argon2PasswordHasher } from "../src/adapters/cloudflare/passwords";
import { createDb } from "../src/db/client";
import { apiTokens, evalRounds, llmCascadeRoutings, memberships, pairs, productSnapshots, queries, querySetMembers, querySets, raterQualifications, searchSources, users } from "@queryjudge/core/db/schema";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_PROJECT_ID,
  DEMO_ADMIN_USER_ID,
  DEMO_PASSWORD,
  DEMO_RATER_EMAIL,
  DEMO_RATER_USER_ID,
  DEMO_TENANT_ID,
} from "@queryjudge/core/demo/constants";
import { DEMO_QUERIES } from "@queryjudge/core/demo/fixtures";
import { seedDemoBase } from "@queryjudge/core/demo/seed-base";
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
    await seedDemoBase(db, argon2PasswordHasher);
    await seedDemoBase(db, argon2PasswordHasher); // idempotent: wipe then re-insert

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

    // Two seeded query sets drawn by the real sampling core: the stratified
    // benchmark (3/4/6 across head/mid/tail) and the PPS traffic sample (8).
    const sets = await db.select().from(querySets);
    expect(sets.map((s) => s.id).sort()).toEqual(["demo-qs-benchmark", "demo-qs-traffic"]);
    const benchmark = sets.find((s) => s.id === "demo-qs-benchmark")!;
    expect(benchmark.method).toBe("stratified");
    const benchmarkSpec = JSON.parse(benchmark.spec);
    expect(benchmarkSpec.library_size).toBe(DEMO_QUERIES.length);
    expect(benchmarkSpec.strata.boundaries.length).toBeGreaterThan(0);
    const benchmarkMembers = await db
      .select()
      .from(querySetMembers)
      .where(eq(querySetMembers.querySetId, "demo-qs-benchmark"));
    expect(benchmarkMembers).toHaveLength(13);
    const byStratum = benchmarkMembers.reduce<Record<string, number>>((acc, m) => {
      acc[m.stratum ?? ""] = (acc[m.stratum ?? ""] ?? 0) + 1;
      return acc;
    }, {});
    expect(byStratum).toEqual({ head: 3, mid: 4, tail: 6 });
    for (const m of benchmarkMembers) {
      expect(m.source).toBe("sampled");
      expect(m.inclusionProb).toBeGreaterThan(0);
      expect(m.inclusionProb).toBeLessThanOrEqual(1);
    }
    const trafficMembers = await db
      .select()
      .from(querySetMembers)
      .where(eq(querySetMembers.querySetId, "demo-qs-traffic"));
    expect(trafficMembers).toHaveLength(8);

    // Two mock search sources with preset request/response templates and
    // secret-free auth.
    const sources = await db.select().from(searchSources);
    expect(sources.map((s) => s.id).sort()).toEqual(["demo-ss-es", "demo-ss-rest"]);
    for (const s of sources) {
      expect(JSON.parse(s.authConfig).type).toBe("none");
      expect(JSON.parse(s.requestTpl).method).toMatch(/GET|POST/);
      expect(s.endpoint).toContain("queryjudge.dev");
    }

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
    await seedDemoBase(db, argon2PasswordHasher);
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

describe("demo seed base — cascade routing wipe", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("wipes llm_cascade_routings before pairs so a visitor cascade round cannot wedge the reseed", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db, argon2PasswordHasher);

    const query = (
      await db
        .select({ id: queries.id })
        .from(queries)
        .where(eq(queries.projectId, DEMO_PROJECT_ID))
        .limit(1)
    )[0];
    expect(query).toBeTruthy();

    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId: DEMO_PROJECT_ID,
      name: "visitor cascade",
      status: "rating",
    });
    const productId = `demo-product-${crypto.randomUUID()}`;
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId: DEMO_PROJECT_ID,
      productId,
      title: "t",
      fingerprint: `fp-${productId}`,
      roundId,
    });
    const pairId = crypto.randomUUID();
    await db.insert(pairs).values({
      id: pairId,
      roundId,
      queryId: query.id,
      productId,
      snapshotId,
      rank: 1,
      status: "finalized",
    });
    await db.insert(llmCascadeRoutings).values({
      id: crypto.randomUUID(),
      pairId,
      roundId,
      decision: "finalize_single",
      triggers: "[]",
      primaryConfidence: 0.9,
    });

    await expect(seedDemoBase(db, argon2PasswordHasher)).resolves.toBeUndefined();
    expect(
      await db.select().from(llmCascadeRoutings).where(eq(llmCascadeRoutings.pairId, pairId)),
    ).toHaveLength(0);
  });
});

describe("demo seed base — api token wipe", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("wipes demo-tenant api tokens before users so reseed cannot hit the users FK", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db, argon2PasswordHasher);

    await db.insert(apiTokens).values({
      id: "demo-token-wipe",
      tenantId: DEMO_TENANT_ID,
      userId: DEMO_RATER_USER_ID,
      name: "演示历史 token",
      tokenHash: "hash-demo-token-wipe",
      prefix: "qj_demo",
    });

    await expect(seedDemoBase(db, argon2PasswordHasher)).resolves.toBeUndefined();
    expect(
      await db.select().from(apiTokens).where(eq(apiTokens.id, "demo-token-wipe")),
    ).toHaveLength(0);
  });
});
