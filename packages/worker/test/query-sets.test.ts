/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import { createDb } from "../src/db/client";
import {
  auditLogs,
  memberships,
  queries,
  querySetMembers,
  querySets,
  tenants,
  users,
  type MembershipRole,
} from "../src/db/schema";
import type { Env } from "../src/env";
import { makeQualifiedRater } from "./helpers";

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

let projectId = "";
let tenantId = "";
let adminCookie: string;
let raterCookie: string;
let otherTenantCookie: string;
let emptyProjectId = "";

// Library fixture: 10 queries with frequencies 1..10 (head tier = freq 10
// only, mid = 9/8/7, tail = 6..1 under the default 0.1/0.3/0.6 quantile
// cuts) plus 3 null-frequency queries that must land in the unknown stratum.
const LIBRARY_SIZE = 13;
const NULL_FREQ_IDS = new Set<string>();

async function seedQuery(
  forProjectId: string,
  text: string,
  frequency: number | null,
  category: string | null,
  queryType: string | null,
): Promise<string> {
  const db = createDb(env as Env);
  const id = crypto.randomUUID();
  await db.insert(queries).values({
    id,
    projectId: forProjectId,
    text,
    category,
    queryType,
    frequency,
    hash: `hash-${text}`,
  });
  return id;
}

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<string> {
  const db = createDb(env as Env);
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
  return `re_session=${token}`;
}

function fetchQuerySets(
  path: string,
  init: RequestInit & { cookie?: string } = {},
  forProjectId: string = projectId,
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}/api/projects/${forProjectId}/query-sets${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

function preview(cookie: string, body: unknown): Promise<Response> {
  return fetchQuerySets("/preview", {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

function createSet(cookie: string, body: unknown): Promise<Response> {
  return fetchQuerySets("", {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

async function membersOf(setId: string) {
  const db = createDb(env as Env);
  return db
    .select()
    .from(querySetMembers)
    .where(eq(querySetMembers.querySetId, setId));
}

const STRATIFIED_SPEC = {
  method: "stratified",
  seed: 42,
  strata: {
    mode: "auto_quantile",
    quota: { head: 1, mid: 2, tail: 3, unknown: 1 },
  },
};

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

  const res = await SELF.fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
    }),
  });
  expect(res.status).toBe(200);
  adminCookie = res.headers.get("set-cookie")!.split(";")[0];

  const db = createDb(env as Env);
  const adminRows = await db
    .select({ tenantId: users.tenantId })
    .from(users)
    .where(eq(users.email, "admin@example.com"));
  tenantId = adminRows[0].tenantId;

  const created = await SELF.fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ name: "query-set-target" }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { id: string }).id;

  const emptyCreated = await SELF.fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ name: "empty-library" }),
  });
  expect(emptyCreated.status).toBe(201);
  emptyProjectId = ((await emptyCreated.json()) as { id: string }).id;

  for (let i = 1; i <= 10; i++) {
    await seedQuery(
      projectId,
      `freq-${i}`,
      i,
      i % 2 === 0 ? "cat-a" : "cat-b",
      i % 2 === 0 ? "nav" : "info",
    );
  }
  for (const text of ["null-one", "null-two", "null-three"]) {
    NULL_FREQ_IDS.add(await seedQuery(projectId, text, null, null, null));
  }

  raterCookie = (
    await makeQualifiedRater(db, env.SESSIONS, {
      email: "rater@example.com",
      tenantId,
      projectId,
    })
  ).cookie;

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = await makeUser(
    "other@example.com",
    "tenant_admin",
    otherTenantId,
  );
});

describe("role gate", () => {
  it("(a) returns 403 for a rater on both endpoints", async () => {
    const prev = await preview(raterCookie, {
      spec: { method: "random", size: 5, seed: 1 },
    });
    expect(prev.status).toBe(403);
    expect(await prev.json()).toEqual({ error: "forbidden" });

    const res = await createSet(raterCookie, {
      name: "nope",
      spec: { method: "random", size: 5, seed: 1 },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("returns 401 without a session", async () => {
    const prev = await fetchQuerySets("/preview", {
      method: "POST",
      body: JSON.stringify({ spec: { method: "random", size: 5, seed: 1 } }),
    });
    expect(prev.status).toBe(401);
  });
});

describe("preview", () => {
  it("(b) returns stratum populations without persisting anything", async () => {
    const res = await preview(adminCookie, {
      spec: {
        method: "stratified",
        seed: 7,
        strata: { mode: "auto_quantile" },
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stats: {
        frameSize: number;
        excludedNullFrequency: number;
        strata: { key: string; population: number; quota: number }[];
      };
      estimated_size: number;
    };
    expect(body.stats.frameSize).toBe(LIBRARY_SIZE);
    expect(body.stats.excludedNullFrequency).toBe(0);
    expect(body.stats.strata).toEqual([
      { key: "head", population: 1, quota: 0 },
      { key: "mid", population: 3, quota: 0 },
      { key: "tail", population: 6, quota: 0 },
      { key: "unknown", population: 3, quota: 0 },
    ]);
    expect(body.estimated_size).toBe(0);

    const db = createDb(env as Env);
    expect(await db.select().from(querySets)).toHaveLength(0);
    expect(await db.select().from(querySetMembers)).toHaveLength(0);
  });

  it("reports estimated_size as the actual draw size for random and pps", async () => {
    const random = await preview(adminCookie, {
      spec: { method: "random", size: 5, seed: 3 },
    });
    expect(random.status).toBe(200);
    const randomBody = (await random.json()) as {
      stats: { frameSize: number; strata: unknown[] };
      estimated_size: number;
    };
    expect(randomBody.estimated_size).toBe(5);
    expect(randomBody.stats.frameSize).toBe(LIBRARY_SIZE);
    expect(randomBody.stats.strata).toEqual([]);

    // PPS excludes the 3 null-frequency queries from the eligible frame.
    const pps = await preview(adminCookie, {
      spec: { method: "pps", size: 50, seed: 3 },
    });
    expect(pps.status).toBe(200);
    const ppsBody = (await pps.json()) as {
      stats: { excludedNullFrequency: number };
      estimated_size: number;
    };
    expect(ppsBody.stats.excludedNullFrequency).toBe(3);
    expect(ppsBody.estimated_size).toBe(10);
  });

  it("(e) maps SamplingError codes to 400 verbatim", async () => {
    const res = await preview(adminCookie, {
      spec: {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", quota: { head: 2 } },
      },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "quota_exceeds_population" });
  });
});

describe("create", () => {
  it("(c) persists the same draw preview announced, reproducibly per seed", async () => {
    const prev = await preview(adminCookie, { spec: STRATIFIED_SPEC });
    expect(prev.status).toBe(200);
    const prevBody = (await prev.json()) as {
      stats: { strata: { key: string; population: number; quota: number }[] };
      estimated_size: number;
    };

    const res1 = await createSet(adminCookie, {
      name: "consistency-1",
      spec: STRATIFIED_SPEC,
    });
    expect(res1.status).toBe(201);
    const set1 = ((await res1.json()) as { set: Record<string, unknown> }).set;
    expect(set1).toMatchObject({
      name: "consistency-1",
      description: null,
      method: "stratified",
      member_count: 7,
    });
    expect(typeof set1.id).toBe("string");
    expect(typeof set1.created_at).toBe("string");

    const res2 = await createSet(adminCookie, {
      name: "consistency-2",
      spec: STRATIFIED_SPEC,
    });
    expect(res2.status).toBe(201);
    const set2 = ((await res2.json()) as { set: Record<string, unknown> }).set;

    const members1 = await membersOf(set1.id as string);
    const members2 = await membersOf(set2.id as string);
    expect(members1).toHaveLength(prevBody.estimated_size);

    // Per-stratum member counts equal the preview's announced quotas.
    for (const s of prevBody.stats.strata) {
      expect(
        members1.filter((m) => m.stratum === s.key),
        `stratum ${s.key}`,
      ).toHaveLength(s.quota);
    }

    // Same spec + seed ⇒ identical members (query, stratum, probability).
    const keyOf = (m: (typeof members1)[number]) =>
      `${m.queryId}|${m.stratum}|${m.inclusionProb}`;
    expect(members1.map(keyOf).sort()).toEqual(members2.map(keyOf).sort());
  });

  it("(d) stamps the stored spec with library_size, drawn_at and effective boundaries", async () => {
    const res = await createSet(adminCookie, {
      name: "stamped",
      spec: STRATIFIED_SPEC,
    });
    expect(res.status).toBe(201);
    const set = ((await res.json()) as { set: { id: string } }).set;

    const db = createDb(env as Env);
    const rows = await db.select().from(querySets).where(eq(querySets.id, set.id));
    const stored = JSON.parse(rows[0].spec) as Record<string, unknown>;
    expect(stored).toMatchObject({
      method: "stratified",
      seed: 42,
      library_size: LIBRARY_SIZE,
      strata: {
        mode: "auto_quantile",
        quota: { head: 1, mid: 2, tail: 3, unknown: 1 },
        // Auto-quantile cuts materialized to numeric min_freq archive values.
        boundaries: [
          { key: "head", min_freq: 10 },
          { key: "mid", min_freq: 7 },
          { key: "tail", min_freq: 1 },
        ],
      },
    });
    expect(typeof stored.drawn_at).toBe("string");
    expect(Number.isNaN(Date.parse(stored.drawn_at as string))).toBe(false);
  });

  it("echoes manual boundaries desc-sorted into the stored spec", async () => {
    const res = await createSet(adminCookie, {
      name: "manual",
      spec: {
        method: "stratified",
        seed: 9,
        strata: {
          mode: "manual",
          // Deliberately ascending; the archive is min_freq-descending.
          boundaries: [
            { key: "lo", min_freq: 0 },
            { key: "hi", min_freq: 8 },
          ],
          quota: { hi: 2, lo: 2, unknown: 1 },
        },
      },
    });
    expect(res.status).toBe(201);
    const set = ((await res.json()) as { set: { id: string } }).set;

    const db = createDb(env as Env);
    const rows = await db.select().from(querySets).where(eq(querySets.id, set.id));
    const stored = JSON.parse(rows[0].spec) as {
      strata: { boundaries: { key: string; min_freq: number }[] };
    };
    expect(stored.strata.boundaries).toEqual([
      { key: "hi", min_freq: 8 },
      { key: "lo", min_freq: 0 },
    ]);

    const members = await membersOf(set.id);
    expect(members).toHaveLength(5);
    expect(members.filter((m) => m.stratum === "hi")).toHaveLength(2);
    expect(members.filter((m) => m.stratum === "lo")).toHaveLength(2);
    expect(members.filter((m) => m.stratum === "unknown")).toHaveLength(1);
  });

  it("(e) rejects a quota over the stratum population with 400", async () => {
    const res = await createSet(adminCookie, {
      name: "over",
      spec: {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", quota: { head: 2 } },
      },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "quota_exceeds_population" });
  });

  it("(f) writes a query_set.create audit row", async () => {
    const res = await createSet(adminCookie, {
      name: "audited",
      spec: { method: "random", size: 4, seed: 11 },
    });
    expect(res.status).toBe(201);
    const set = ((await res.json()) as { set: { id: string } }).set;

    const db = createDb(env as Env);
    const rows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "query_set.create"),
          eq(auditLogs.entityId, set.id),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      entity: "query_set",
      entityId: set.id,
    });
    expect(JSON.parse(rows[0].detail!)).toEqual({
      name: "audited",
      method: "random",
      member_count: 4,
    });
  });

  it("(g) returns 404 for a project owned by another tenant", async () => {
    const prev = await preview(otherTenantCookie, {
      spec: { method: "random", size: 5, seed: 1 },
    });
    expect(prev.status).toBe(404);
    expect(await prev.json()).toEqual({ error: "not_found" });

    const res = await createSet(otherTenantCookie, {
      name: "nope",
      spec: { method: "random", size: 5, seed: 1 },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("(h) draws null-frequency queries only into the unknown stratum", async () => {
    const res = await createSet(adminCookie, {
      name: "null-policy",
      spec: STRATIFIED_SPEC,
    });
    expect(res.status).toBe(201);
    const set = ((await res.json()) as { set: { id: string } }).set;

    const db = createDb(env as Env);
    const rows = await db
      .select({
        stratum: querySetMembers.stratum,
        queryId: querySetMembers.queryId,
        frequency: queries.frequency,
        source: querySetMembers.source,
        inclusionProb: querySetMembers.inclusionProb,
      })
      .from(querySetMembers)
      .innerJoin(queries, eq(querySetMembers.queryId, queries.id))
      .where(eq(querySetMembers.querySetId, set.id));

    const unknownMembers = rows.filter((r) => r.stratum === "unknown");
    expect(unknownMembers).toHaveLength(1);
    // inclusionProb persists the core's per-stratum quota/population.
    const expectedProb: Record<string, number> = {
      head: 1 / 1,
      mid: 2 / 3,
      tail: 3 / 6,
      unknown: 1 / 3,
    };
    for (const row of rows) {
      expect(row.source).toBe("sampled");
      expect(row.inclusionProb).toBeCloseTo(expectedProb[row.stratum!], 10);
      if (row.stratum === "unknown") {
        expect(row.frequency).toBeNull();
        expect(NULL_FREQ_IDS.has(row.queryId)).toBe(true);
      } else {
        expect(row.frequency).not.toBeNull();
      }
    }
  });
});

describe("spec validation", () => {
  it("rejects a member total over 50000 with set_too_large", async () => {
    const res = await createSet(adminCookie, {
      name: "too-big",
      spec: {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", quota: { tail: 50001 } },
      },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "set_too_large" });
  });

  it("returns 400 empty_frame when the library is empty", async () => {
    const res = await createSet(adminCookie, {
      name: "empty",
      spec: { method: "random", size: 10, seed: 1 },
    });
    // The empty-library project has no queries at all.
    const viaEmpty = await fetchQuerySets(
      "",
      {
        method: "POST",
        cookie: adminCookie,
        body: JSON.stringify({
          name: "empty",
          spec: { method: "random", size: 10, seed: 1 },
        }),
      },
      emptyProjectId,
    );
    expect(viaEmpty.status).toBe(400);
    expect(await viaEmpty.json()).toEqual({ error: "empty_frame" });
    expect(res.status).toBe(201);
  });

  it("rejects numerically unsound specs at the zod layer", async () => {
    const cases: unknown[] = [
      // size out of range
      { method: "random", size: 0, seed: 1 },
      { method: "pps", size: 50001, seed: 1 },
      // seed missing / negative / non-integer
      { method: "random", size: 5 },
      { method: "random", size: 5, seed: -1 },
      { method: "random", size: 5, seed: 1.5 },
      // v1 methods only
      { method: "badcase_collect", size: 5, seed: 1 },
      // quota values must be non-negative integers
      {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", quota: { head: -1 } },
      },
      {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", quota: { head: 1.5 } },
      },
      // tiers must be positive and sum to 1
      {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", tiers: { head: 0.5, mid: 0.5, tail: 0.5 } },
      },
      {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", tiers: { head: 0, mid: 0.4, tail: 0.6 } },
      },
      // manual boundaries: min_freq must be >= 0
      {
        method: "stratified",
        seed: 1,
        strata: { mode: "manual", boundaries: [{ key: "a", min_freq: -3 }] },
      },
    ];
    for (const spec of cases) {
      const res = await createSet(adminCookie, { name: "bad", spec });
      expect(res.status, JSON.stringify(spec)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        "invalid_params",
      );
    }
  });

  it("rejects a missing or overlong name", async () => {
    const missing = await createSet(adminCookie, {
      spec: { method: "random", size: 5, seed: 1 },
    });
    expect(missing.status).toBe(400);
    const overlong = await createSet(adminCookie, {
      name: "x".repeat(201),
      spec: { method: "random", size: 5, seed: 1 },
    });
    expect(overlong.status).toBe(400);
  });
});
