/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, desc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { auditLog } from "@queryjudge/core/audit/log";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  arbitrations,
  assignments,
  auditLogs,
  evalRounds,
  goldenTasks,
  judgments,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { qualifyRater } from "./helpers";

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

let db: DrizzleDb;
let tenantId = "";
let otherTenantId = "";
let projectId = "";
let otherProjectId = "";
let queryId = "";

let adminId = "";
let adminCookie = "";
let pmId = "";
let pmCookie = "";
let raterId = "";
let raterCookie = "";
let rater2Id = "";
let rater2Cookie = "";
let arbitratorId = "";
let arbitratorCookie = "";
let otherPmCookie = "";

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name: email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId: forTenant,
    role,
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  return { userId, cookie: `re_session=${token}` };
}

function post(
  path: string,
  cookie: string,
  body: unknown,
): Promise<Response> {
  return SELF.fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

function patch(
  path: string,
  cookie: string,
  body: unknown,
): Promise<Response> {
  return SELF.fetch(`${BASE}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

function get(path: string, cookie: string): Promise<Response> {
  return SELF.fetch(`${BASE}${path}`, { headers: { cookie } });
}

/** All audit rows for one action, newest first. */
async function logsFor(action: string) {
  return db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.action, action))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id));
}

/** One pair-bound assignment for the given rater in a fresh rating round. */
async function makeAssignment(
  productId: string,
  userId: string,
): Promise<{ roundId: string; pairId: string; assignmentId: string }> {
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId,
    projectId,
    name: `round-${productId}`,
    status: "rating",
  });
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: `Product ${productId}`,
    fingerprint: `fp-${productId}`,
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId,
    snapshotId,
    rank: 1,
  });
  const assignmentId = crypto.randomUUID();
  await db.insert(assignments).values({ id: assignmentId, pairId, userId, seq: 1 });
  return { roundId, pairId, assignmentId };
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Audit Tenant" });
  otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });

  projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "Audit Project" });
  otherProjectId = crypto.randomUUID();
  await db
    .insert(projects)
    .values({ id: otherProjectId, tenantId: otherTenantId, name: "Other Project" });

  queryId = crypto.randomUUID();
  await db
    .insert(queries)
    .values({ id: queryId, projectId, text: "咖啡机", hash: "hash-audit" });

  ({ userId: adminId, cookie: adminCookie } = await makeUser(
    "admin@audit.test",
    "tenant_admin",
    tenantId,
  ));
  ({ userId: pmId, cookie: pmCookie } = await makeUser(
    "pm@audit.test",
    "project_manager",
    tenantId,
  ));
  ({ userId: raterId, cookie: raterCookie } = await makeUser(
    "rater@audit.test",
    "rater",
    tenantId,
  ));
  ({ userId: rater2Id, cookie: rater2Cookie } = await makeUser(
    "rater2@audit.test",
    "rater",
    tenantId,
  ));
  ({ userId: arbitratorId, cookie: arbitratorCookie } = await makeUser(
    "arb@audit.test",
    "arbitrator",
    tenantId,
  ));
  ({ cookie: otherPmCookie } = await makeUser(
    "pm@other.test",
    "project_manager",
    otherTenantId,
  ));
});

describe("audit_logs table", () => {
  it("writes and reads back an audit row through the helper", async () => {
    await auditLog(db, {
      tenantId,
      projectId,
      userId: adminId,
      action: "test.action",
      entity: "test_entity",
      entityId: "entity-1",
      detail: { hello: "world", n: 1 },
    });

    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "test.action"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      userId: adminId,
      action: "test.action",
      entity: "test_entity",
      entityId: "entity-1",
    });
    expect(JSON.parse(rows[0].detail!)).toEqual({ hello: "world", n: 1 });
    expect(rows[0].createdAt).toBeInstanceOf(Date);
  });

  it("defaults optional fields to null", async () => {
    await auditLog(db, { tenantId, action: "test.minimal", entity: "thing" });
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "test.minimal"));
    expect(rows).toHaveLength(1);
    expect(rows[0].projectId).toBeNull();
    expect(rows[0].userId).toBeNull();
    expect(rows[0].entityId).toBeNull();
    expect(rows[0].detail).toBeNull();
  });

  it("creates the tenant and project created_at indexes", async () => {
    const result = await db.run(sql`
      SELECT name FROM sqlite_master
      WHERE type = 'index' AND tbl_name = 'audit_logs'
    `);
    const names = result.results.map((r) => (r as { name: string }).name);
    expect(names).toContain("audit_logs_tenant_id_created_at_idx");
    expect(names).toContain("audit_logs_project_id_created_at_idx");
  });
});

describe("instrumentation", () => {
  it("logs judgment.submit on the pair submission path", async () => {
    const { pairId, assignmentId } = await makeAssignment("p-judge", raterId);
    const res = await post(`/api/tasks/${assignmentId}/submit`, raterCookie, {
      grade: 3,
    });
    expect(res.status).toBe(200);

    const judgment = await db
      .select()
      .from(judgments)
      .where(eq(judgments.pairId, pairId));
    const rows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "judgment.submit"),
          eq(auditLogs.entityId, judgment[0].id),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      userId: raterId,
      entity: "judgment",
      entityId: judgment[0].id,
    });
    expect(JSON.parse(rows[0].detail!)).toEqual({
      pair_id: pairId,
      assignment_id: assignmentId,
      grade: 3,
      result: "recorded",
    });
  });

  it("logs arbitration.submit", async () => {
    // Drive a pair into arbitration with two disagreeing initial votes.
    const first = await makeAssignment("p-arb", raterId);
    const secondAssignment = crypto.randomUUID();
    await db.insert(assignments).values({
      id: secondAssignment,
      pairId: first.pairId,
      userId: rater2Id,
      seq: 2,
    });
    expect(
      (await post(`/api/tasks/${first.assignmentId}/submit`, raterCookie, { grade: 3 }))
        .status,
    ).toBe(200);
    expect(
      (
        await post(`/api/tasks/${secondAssignment}/submit`, rater2Cookie, {
          grade: 1,
          reason: "irrelevant",
        })
      ).status,
    ).toBe(200);

    const res = await post(
      `/api/arbitration/${first.pairId}/submit`,
      arbitratorCookie,
      { grade: 2, reason: "middle ground" },
    );
    expect(res.status).toBe(200);

    const rows = await logsFor("arbitration.submit");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      userId: arbitratorId,
      entity: "arbitration",
    });
    const detail = JSON.parse(rows[0].detail!);
    expect(detail.pair_id).toBe(first.pairId);
    expect(detail.grade).toBe(2);
    // entity_id points at the arbitration record.
    const arb = await db
      .select({ id: arbitrations.id })
      .from(arbitrations)
      .where(eq(arbitrations.pairId, first.pairId));
    expect(rows[0].entityId).toBe(arb[0].id);
  });

  it("logs invalidation.reuse with the exemption reason", async () => {
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "round-reuse",
      status: "draft",
    });
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: "p-reuse",
      title: "Reuse Product",
      fingerprint: "fp-reuse",
      roundId,
    });
    const pairId = crypto.randomUUID();
    await db.insert(pairs).values({
      id: pairId,
      roundId,
      queryId,
      productId: "p-reuse",
      snapshotId,
      rank: 1,
      status: "invalidated",
      prevGrade: 2,
      prevFingerprint: "fp-reuse-prev",
    });

    const res = await post(`/api/rounds/${roundId}/invalidations/resolve`, pmCookie, {
      pair_ids: [pairId],
      action: "reuse",
      reason: "商品未变化",
    });
    expect(res.status).toBe(200);

    const rows = await logsFor("invalidation.reuse");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      userId: pmId,
      entity: "pair",
    });
    const detail = JSON.parse(rows[0].detail!);
    expect(detail.round_id).toBe(roundId);
    expect(detail.pair_ids).toEqual([pairId]);
    expect(detail.resolved).toBe(1);
    expect(detail.reason).toBe("商品未变化");
  });

  it("logs llm_config.create and llm_config.update without the api key", async () => {
    const create = await post(`/api/projects/${projectId}/llm-configs`, pmCookie, {
      name: "Judge One",
      provider: "workers_ai",
      model: "@cf/meta/llama-3.1-8b-instruct",
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as { id: string };

    const update = await patch(
      `/api/projects/${projectId}/llm-configs/${created.id}`,
      pmCookie,
      { name: "Judge Renamed" },
    );
    expect(update.status).toBe(200);

    const creates = await logsFor("llm_config.create");
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({
      tenantId,
      projectId,
      userId: pmId,
      entity: "llm_config",
      entityId: created.id,
    });
    expect(JSON.parse(creates[0].detail!)).toMatchObject({
      name: "Judge One",
      provider: "workers_ai",
    });

    const updates = await logsFor("llm_config.update");
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      tenantId,
      projectId,
      userId: pmId,
      entity: "llm_config",
      entityId: created.id,
    });
    const detail = JSON.parse(updates[0].detail!);
    expect(detail.name).toBe("Judge Renamed");
    expect(detail.provider).toBe("workers_ai");
    // The credential never leaks into the audit detail.
    expect(detail).not.toHaveProperty("api_key");
    expect(updates[0].detail).not.toContain("api_key");
  });

  it("logs round.start", async () => {
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "round-to-start",
      status: "draft",
    });
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: "p-start",
      title: "Start Product",
      fingerprint: "fp-start",
      roundId,
    });
    await db.insert(pairs).values({
      id: crypto.randomUUID(),
      roundId,
      queryId,
      productId: "p-start",
      snapshotId,
      rank: 1,
    });

    const res = await post(`/api/rounds/${roundId}/start`, pmCookie, {});
    expect(res.status).toBe(200);

    const rows = await logsFor("round.start");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      userId: pmId,
      entity: "round",
      entityId: roundId,
    });
    expect(JSON.parse(rows[0].detail!)).toEqual({ name: "round-to-start" });
  });

  it("logs breaker.suspend when the circuit breaker suspends a rater", async () => {
    const suspendProjectId = crypto.randomUUID();
    await db.insert(projects).values({
      id: suspendProjectId,
      tenantId,
      name: "Suspend Project",
      qcConfig: JSON.stringify({
        breaker: {
          consecutiveWrong: 2,
          windowSize: 20,
          minAccuracy: 0.7,
          action: "suspend",
        },
      }),
    });
    const suspendQueryId = crypto.randomUUID();
    await db.insert(queries).values({
      id: suspendQueryId,
      projectId: suspendProjectId,
      text: "query-suspend",
      hash: `hash-${suspendProjectId}`,
    });
    const goldenTaskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId: suspendProjectId,
      queryId: suspendQueryId,
      productId: "p-golden",
      grade: 3,
      rationale: "known good",
    });
    const goldenTask2Id = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTask2Id,
      projectId: suspendProjectId,
      queryId: suspendQueryId,
      productId: "p-golden-2",
      grade: 3,
      rationale: "known good too",
    });
    await qualifyRater(db, suspendProjectId, raterId);

    const goldenAssignment = async (taskId: string) => {
      const id = crypto.randomUUID();
      await db.insert(assignments).values({
        id,
        pairId: null,
        userId: raterId,
        kind: "golden",
        seq: 1,
        goldenTaskId: taskId,
      });
      return id;
    };
    // Two wrong in-task golden answers trip the consecutiveWrong=2 breaker.
    const a1 = await goldenAssignment(goldenTaskId);
    expect(
      (await post(`/api/tasks/${a1}/submit`, raterCookie, { grade: 2 })).status,
    ).toBe(200);
    const a2 = await goldenAssignment(goldenTask2Id);
    expect(
      (await post(`/api/tasks/${a2}/submit`, raterCookie, { grade: 2 })).status,
    ).toBe(200);

    const rows = await logsFor("breaker.suspend");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId: suspendProjectId,
      userId: raterId,
      entity: "user",
      entityId: raterId,
    });
    expect(JSON.parse(rows[0].detail!)).toEqual({ reason: "consecutive" });
  });

  it("logs member.invite without the initial password", async () => {
    const res = await post("/api/members", adminCookie, {
      email: "invited@audit.test",
      name: "Invited Rater",
      role: "rater",
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      user: { id: string };
      initialPassword: string;
    };

    const rows = await logsFor("member.invite");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      userId: adminId,
      entity: "user",
      entityId: body.user.id,
    });
    // Tenant-level action: no project attribution.
    expect(rows[0].projectId).toBeNull();
    const detail = JSON.parse(rows[0].detail!);
    expect(detail).toMatchObject({ email: "invited@audit.test", role: "rater" });
    expect(detail).not.toHaveProperty("initialPassword");
    expect(rows[0].detail).not.toContain(body.initialPassword);
  });
});

describe("GET /api/projects/:id/audit-logs", () => {
  it("lists project logs newest-first with parsed detail", async () => {
    const res = await get(`/api/projects/${projectId}/audit-logs`, pmCookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      logs: Array<Record<string, unknown>>;
      total: number;
      page: number;
      pages: number;
    };
    expect(body.page).toBe(1);
    expect(body.total).toBeGreaterThan(0);
    expect(body.pages).toBe(Math.ceil(body.total / 50));
    expect(body.logs.length).toBe(Math.min(body.total, 50));
    // Newest first: the member.invite row from the previous describe block
    // is tenant-scoped (project_id null) and must NOT appear here.
    expect(body.logs.every((l) => l.project_id === projectId)).toBe(true);
    const first = body.logs[0] as { action: string; detail: unknown };
    expect(typeof first.detail).not.toBe("string");
  });

  it("filters by action and entity", async () => {
    await auditLog(db, {
      tenantId,
      projectId,
      action: "filter.a",
      entity: "round",
      entityId: "r-1",
    });
    await auditLog(db, {
      tenantId,
      projectId,
      action: "filter.b",
      entity: "widget",
      entityId: "w-1",
    });

    const byAction = (await (
      await get(`/api/projects/${projectId}/audit-logs?action=filter.a`, pmCookie)
    ).json()) as { logs: Array<{ action: string }>; total: number };
    expect(byAction.total).toBe(1);
    expect(byAction.logs[0].action).toBe("filter.a");

    const byEntity = (await (
      await get(`/api/projects/${projectId}/audit-logs?entity=widget`, pmCookie)
    ).json()) as { logs: Array<{ entity: string; action: string }>; total: number };
    expect(byEntity.total).toBe(1);
    expect(byEntity.logs[0].entity).toBe("widget");
    expect(byEntity.logs[0].action).toBe("filter.b");
  });

  it("filters by from/to unix seconds", async () => {
    for (const t of [1000, 2000, 3000]) {
      await db.insert(auditLogs).values({
        id: crypto.randomUUID(),
        tenantId,
        projectId,
        action: "window.test",
        entity: "round",
        createdAt: new Date(t * 1000),
      });
    }
    const res = await get(
      `/api/projects/${projectId}/audit-logs?action=window.test&from=1500&to=2500`,
      pmCookie,
    );
    const body = (await res.json()) as {
      logs: Array<{ created_at: string }>;
      total: number;
    };
    expect(body.total).toBe(1);
    expect(new Date(body.logs[0].created_at).getTime()).toBe(2000 * 1000);
  });

  it("paginates 50 per page", async () => {
    for (let i = 0; i < 55; i++) {
      await db.insert(auditLogs).values({
        id: crypto.randomUUID(),
        tenantId,
        projectId,
        action: "page.test",
        entity: "round",
        createdAt: new Date(10_000_000 + i),
      });
    }
    const page1 = (await (
      await get(`/api/projects/${projectId}/audit-logs?action=page.test`, pmCookie)
    ).json()) as { logs: unknown[]; total: number; page: number; pages: number };
    expect(page1.total).toBe(55);
    expect(page1.pages).toBe(2);
    expect(page1.page).toBe(1);
    expect(page1.logs).toHaveLength(50);

    const page2 = (await (
      await get(
        `/api/projects/${projectId}/audit-logs?action=page.test&page=2`,
        pmCookie,
      )
    ).json()) as { logs: unknown[]; page: number };
    expect(page2.page).toBe(2);
    expect(page2.logs).toHaveLength(5);

    const page3 = (await (
      await get(
        `/api/projects/${projectId}/audit-logs?action=page.test&page=3`,
        pmCookie,
      )
    ).json()) as { logs: unknown[]; page: number; pages: number };
    expect(page3.logs).toHaveLength(0);
    expect(page3.pages).toBe(2);
  });

  it("returns 404 for a cross-tenant project", async () => {
    const res = await get(`/api/projects/${projectId}/audit-logs`, otherPmCookie);
    expect(res.status).toBe(404);
    // The other tenant's own project works but shows only its own rows.
    const own = await get(`/api/projects/${otherProjectId}/audit-logs`, otherPmCookie);
    expect(own.status).toBe(200);
    expect(((await own.json()) as { total: number }).total).toBe(0);
  });

  it("returns 403 for a rater", async () => {
    const res = await get(`/api/projects/${projectId}/audit-logs`, raterCookie);
    expect(res.status).toBe(403);
  });
});

describe("best-effort writes", () => {
  it("auditLog swallows db failures and logs them", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      insert: () => ({
        values: () => Promise.reject(new Error("d1 unavailable")),
      }),
    } as unknown as DrizzleDb;
    await expect(
      auditLog(broken, { tenantId, action: "x", entity: "y" }),
    ).resolves.toBeUndefined();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("keeps the business response at 200 when the audit insert fails", async () => {
    await db.run(sql`
      CREATE TRIGGER fail_audit_insert BEFORE INSERT ON audit_logs
      BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END
    `);
    try {
      const res = await patch(`/api/projects/${projectId}`, pmCookie, {
        name: "Renamed Under Failure",
      });
      expect(res.status).toBe(200);
      const row = await db
        .select({ name: projects.name })
        .from(projects)
        .where(eq(projects.id, projectId));
      expect(row[0].name).toBe("Renamed Under Failure");
      // The audit write itself was rejected by the trigger.
      const audits = await logsFor("project.update");
      expect(audits).toHaveLength(0);
    } finally {
      await db.run(sql`DROP TRIGGER IF EXISTS fail_audit_insert`);
    }
  });
});
