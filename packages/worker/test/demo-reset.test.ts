/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { argon2PasswordHasher } from "../src/adapters/cloudflare/passwords";
import { createDb } from "../src/db/client";
import { assignments, evalRounds, goldLabels, goldenTasks, judgments, pairs, projects, queries, querySetMembers, querySets, users } from "@queryjudge/core/db/schema";
import { DEMO_ADMIN_USER_ID, DEMO_PROJECT_ID, DEMO_RATER_USER_ID, DEMO_TENANT_ID } from "@queryjudge/core/demo/constants";
import { seedDemoBase, wipeDemoTenant } from "@queryjudge/core/demo/seed-base";
import type { Env } from "../src/env";
import worker, { app } from "../src/index";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";
const DEMO_ENV = { ...env, DEMO_MODE: "true", DEMO_RESET_TOKEN: "test-token" } as Env;

function resetRequest(token?: string): RequestInit {
  return {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  };
}

describe("POST /api/demo/reset", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("404 when DEMO_MODE off; 503 without token; 401 with wrong token", async () => {
    const off = await app.request(`${BASE}/api/demo/reset`, resetRequest("t"), env as Env);
    expect(off.status).toBe(404);

    const noToken = await app.request(
      `${BASE}/api/demo/reset`,
      resetRequest("t"),
      { ...env, DEMO_MODE: "true" } as Env,
    );
    expect(noToken.status).toBe(503);
    expect(await noToken.json()).toEqual({ error: "demo_reset_not_configured" });

    const wrong = await app.request(`${BASE}/api/demo/reset`, resetRequest("nope"), DEMO_ENV);
    expect(wrong.status).toBe(401);
  });

  it("reseeds demo data and wipes visitor-created rows; idempotent counts", async () => {
    const db = createDb(DEMO_ENV);
    await seedDemoBase(db, argon2PasswordHasher);
    // A visitor creates a project inside the demo tenant.
    await db.insert(projects).values({
      id: "visitor-project-1",
      tenantId: DEMO_TENANT_ID,
      name: "访客乱建的项目",
    });

    const res = await app.request(`${BASE}/api/demo/reset`, resetRequest("test-token"), DEMO_ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const [rater] = await db
      .select()
      .from(users)
      .where(eq(users.id, DEMO_RATER_USER_ID));
    expect(rater).toBeDefined();
    expect(rater.passwordHash.startsWith("pbkdf2-sha256$1000$")).toBe(true);

    const visitors = await db.select().from(projects).where(eq(projects.id, "visitor-project-1"));
    expect(visitors).toHaveLength(0);
    const demoProject = await db.select().from(projects).where(eq(projects.id, DEMO_PROJECT_ID));
    expect(demoProject).toHaveLength(1);

    const countAfterFirst = {
      users: (await db.select().from(users)).length,
      projects: (await db.select().from(projects)).length,
      pairs: (await db.select().from(pairs)).length,
      judgments: (await db.select().from(judgments)).length,
      goldLabels: (await db.select().from(goldLabels)).length,
    };
    await app.request(`${BASE}/api/demo/reset`, resetRequest("test-token"), DEMO_ENV);
    expect((await db.select().from(users)).length).toBe(countAfterFirst.users);
    expect((await db.select().from(projects)).length).toBe(countAfterFirst.projects);
    expect((await db.select().from(pairs)).length).toBe(countAfterFirst.pairs);
    expect((await db.select().from(judgments)).length).toBe(countAfterFirst.judgments);
    expect((await db.select().from(goldLabels)).length).toBe(countAfterFirst.goldLabels);
  });

  it("ignores an unknown cron", async () => {
    const db = createDb(DEMO_ENV);
    await seedDemoBase(db, argon2PasswordHasher);
    await wipeDemoTenant(db);

    const ctx = createExecutionContext();
    await worker.scheduled({ cron: "0 0 1 1 *" } as ScheduledEvent, DEMO_ENV, ctx);
    await waitOnExecutionContext(ctx);
    // No reseed happened.
    expect(await db.select().from(users).where(eq(users.tenantId, DEMO_TENANT_ID))).toHaveLength(0);
  });

  it("daily cron reseeds only in demo mode", async () => {
    const db = createDb(DEMO_ENV);
    await seedDemoBase(db, argon2PasswordHasher);
    await wipeDemoTenant(db);

    const demoCtx = createExecutionContext();
    await worker.scheduled(
      { cron: "17 3 * * *" } as ScheduledEvent,
      DEMO_ENV,
      demoCtx,
    );
    await waitOnExecutionContext(demoCtx);
    const reseeded = await db.select().from(users).where(eq(users.tenantId, DEMO_TENANT_ID));
    expect(reseeded.length).toBeGreaterThan(0);

    // Non-demo env: the same cron leaves the database untouched.
    await wipeDemoTenant(db);
    const plainCtx = createExecutionContext();
    await worker.scheduled(
      { cron: "17 3 * * *" } as ScheduledEvent,
      env as Env,
      plainCtx,
    );
    await waitOnExecutionContext(plainCtx);
    expect(await db.select().from(users).where(eq(users.tenantId, DEMO_TENANT_ID))).toHaveLength(0);
  });
});

describe("wipeDemoTenant FK safety", () => {
  it("wipes cleanly when golden assignments exist", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db, argon2PasswordHasher);

    // A visitor rating session claimed a golden task (assignments.golden_task_id
    // references golden_tasks — the wipe must delete assignments first).
    const goldenTaskId = "demo-gt-wipe";
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId: DEMO_PROJECT_ID,
      queryId: "demo-q-1",
      productId: "P1001",
      grade: 3,
      rationale: "r",
    });
    await db.insert(assignments).values({
      id: "demo-a-wipe",
      pairId: null,
      userId: DEMO_RATER_USER_ID,
      kind: "golden",
      seq: 1,
      status: "assigned",
      goldenTaskId,
    });

    await wipeDemoTenant(db); // must not throw

    expect(await db.select().from(assignments).where(eq(assignments.id, "demo-a-wipe"))).toHaveLength(0);
    expect(await db.select().from(goldenTasks).where(eq(goldenTasks.id, goldenTaskId))).toHaveLength(0);
  });

  it("wipes cleanly when a visitor created a query set referenced by a round", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db, argon2PasswordHasher);

    // A visitor (the demo project_manager account) draws a set and creates
    // a round from it: query_set_members → query_sets → projects/queries
    // and eval_rounds.query_set_id → query_sets must all unwind FK-safely.
    const setId = "demo-qs-wipe";
    const roundId = "demo-round-qs-wipe";
    await db.insert(querySets).values({
      id: setId,
      projectId: DEMO_PROJECT_ID,
      name: "访客建的集合",
      method: "random",
      spec: "{}",
      createdBy: DEMO_ADMIN_USER_ID,
    });
    await db.insert(querySetMembers).values({
      querySetId: setId,
      queryId: "demo-q-1",
      inclusionProb: 1,
    });
    await db.insert(evalRounds).values({
      id: roundId,
      projectId: DEMO_PROJECT_ID,
      name: "集合轮次",
      status: "collecting",
      config: "{}",
      querySetId: setId,
    });

    await wipeDemoTenant(db); // must not throw

    // All four tables come back empty for the demo tenant.
    expect(await db.select().from(querySetMembers)).toHaveLength(0);
    expect(await db.select().from(querySets)).toHaveLength(0);
    expect(await db.select().from(evalRounds)).toHaveLength(0);
    expect(await db.select().from(queries)).toHaveLength(0);
  });
});
