import { applyD1Migrations, env, testPasswordHasher, createDb, app } from "./helpers";
import type { Env } from "./helpers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { apiTokens, evalRounds, llmCascadeRoutings, memberships, pairs, productSnapshots, projects, queries, querySetMembers, querySets, raterQualifications, searchSources, users } from "../src/db/schema";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_PROJECT_ID,
  DEMO_ADMIN_USER_ID,
  DEMO_PASSWORD,
  DEMO_RATER_EMAIL,
  DEMO_RATER_USER_ID,
  DEMO_ROUND_6_ID,
  DEMO_TENANT_ID,
} from "../src/demo/constants";
import { DEMO_QUERIES } from "../src/demo/fixtures";
import { seedDemoBase } from "../src/demo/seed-base";

const BASE = "http://example.com";

describe("demo seed base", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("seeds two loginable demo accounts with split roles, idempotently", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db, testPasswordHasher);
    await seedDemoBase(db, testPasswordHasher); // idempotent: wipe then re-insert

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

    // One seeded query set drawn by the real sampling core: the ten-query
    // headphone benchmark, fully covered by the 2/4/4 stratified quota.
    const sets = await db.select().from(querySets);
    expect(sets.map((s) => s.id)).toEqual(["demo-qs-benchmark"]);
    const benchmark = sets[0];
    expect(benchmark.name).toBe("耳机类目 · 核心查询集");
    expect(benchmark.method).toBe("stratified");
    const benchmarkSpec = JSON.parse(benchmark.spec);
    expect(benchmarkSpec.library_size).toBe(DEMO_QUERIES.length);
    expect(benchmarkSpec.strata.quota).toEqual({ head: 2, mid: 4, tail: 4 });
    expect(benchmarkSpec.strata.boundaries.length).toBeGreaterThan(0);
    const benchmarkMembers = await db
      .select()
      .from(querySetMembers)
      .where(eq(querySetMembers.querySetId, "demo-qs-benchmark"));
    expect(benchmarkMembers).toHaveLength(10);
    const byStratum = benchmarkMembers.reduce<Record<string, number>>((acc, m) => {
      acc[m.stratum ?? ""] = (acc[m.stratum ?? ""] ?? 0) + 1;
      return acc;
    }, {});
    expect(byStratum).toEqual({ head: 2, mid: 4, tail: 4 });
    expect(benchmarkMembers.every((m) => m.source === "sampled" && m.inclusionProb === 1)).toBe(true);

    const project = (await db.select().from(projects).where(eq(projects.id, DEMO_PROJECT_ID)))[0];
    expect(project.name).toBe("耳机类目排序改版（演示）");
    expect(DEMO_ROUND_6_ID).toBe("demo-round-6");

    // Two mock search sources with preset request/response templates and
    // secret-free auth.
    const sources = await db.select().from(searchSources);
    expect(sources.map((s) => s.name).sort()).toEqual(
      ["耳机搜索 · Elasticsearch", "演示通用 REST 源"].sort(),
    );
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
    await seedDemoBase(db, testPasswordHasher);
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
    await seedDemoBase(db, testPasswordHasher);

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

    await expect(seedDemoBase(db, testPasswordHasher)).resolves.toBeUndefined();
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
    await seedDemoBase(db, testPasswordHasher);

    await db.insert(apiTokens).values({
      id: "demo-token-wipe",
      tenantId: DEMO_TENANT_ID,
      userId: DEMO_RATER_USER_ID,
      name: "演示历史 token",
      tokenHash: "hash-demo-token-wipe",
      prefix: "qj_demo",
    });

    await expect(seedDemoBase(db, testPasswordHasher)).resolves.toBeUndefined();
    expect(
      await db.select().from(apiTokens).where(eq(apiTokens.id, "demo-token-wipe")),
    ).toHaveLength(0);
  });
});
