/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  assignments,
  evalRounds,
  goldenResults,
  goldenTasks,
  judgments,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  raterQualifications,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { makeQualifiedRater, qualifyRater } from "./helpers";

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
let projectId = "";
let tenantId = "";
let adminCookie: string;
let cookieA: string;
let cookieB: string;
let cookieC: string;
let userIdA = "";
let otherTenantCookie: string;

interface TaskBody {
  task: null | {
    assignment_id: string;
    pair: { id: string; rank: number };
    query: { text: string };
    product: {
      title: string;
      category: string | null;
      image_url: string | null;
      price: string | null;
      attrs: Record<string, unknown> | null;
    };
    grading: { levels: number };
  };
}

async function fetchNext(
  cookie: string,
  project: string = projectId,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${project}/tasks/next`, {
    headers: { cookie, ...extraHeaders },
  });
}

async function makeUser(
  email: string,
  role: MembershipRole | null,
  forTenant: string,
): Promise<{ userId: string; cookie: string }> {
  const db = createDb(env as Env);
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name: email,
    passwordHash: "unused",
  });
  if (role !== null) {
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId,
      tenantId: forTenant,
      role,
    });
  }
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  return { userId, cookie: `re_session=${token}` };
}

/** Creates a project (optionally with a qc_config override) and imports the
 * shared "coffee maker" query. */
async function createProject(
  name: string,
  qcConfig?: Record<string, unknown>,
): Promise<string> {
  const created = await SELF.fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ name }),
  });
  expect(created.status).toBe(201);
  const id = ((await created.json()) as { id: string }).id;

  if (qcConfig !== undefined) {
    await db
      .update(projects)
      .set({ qcConfig: JSON.stringify(qcConfig) })
      .where(eq(projects.id, id));
  }

  const q = await SELF.fetch(`${BASE}/api/projects/${id}/queries/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ format: "csv", content: "text\ncoffee maker\n" }),
  });
  expect(q.status).toBe(201);
  return id;
}

/** Creates a round with one pair per product id and starts it (status=rating). */
async function createStartedRound(
  name: string,
  productIds: string[],
  forProject: string = projectId,
): Promise<string> {
  const created = await SELF.fetch(`${BASE}/api/projects/${forProject}/rounds`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ name }),
  });
  expect(created.status).toBe(201);
  const roundId = ((await created.json()) as { round: { id: string } }).round.id;

  const rows = productIds.map(
    (pid, i) =>
      `{"query":"coffee maker","product_id":"${pid}","title":"Product ${pid}","category":"kitchen","image_url":"http://img/${pid}.jpg","price":"${100 + i}","rank":${i + 1}}`,
  );
  const imported = await SELF.fetch(`${BASE}/api/rounds/${roundId}/import-results`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ format: "jsonl", content: rows.join("\n") }),
  });
  expect(imported.status).toBe(201);

  const started = await SELF.fetch(`${BASE}/api/rounds/${roundId}/start`, {
    method: "POST",
    headers: { cookie: adminCookie },
  });
  expect(started.status).toBe(200);
  return roundId;
}

async function queryIdOf(forProject: string): Promise<string> {
  const rows = await db
    .select({ id: queries.id })
    .from(queries)
    .where(eq(queries.projectId, forProject))
    .limit(1);
  return rows[0].id;
}

/** Snapshot without a round: golden tasks present their product from the
 * project's latest snapshot, independent of any round. */
async function insertSnapshot(
  forProject: string,
  productId: string,
  title: string,
): Promise<void> {
  await db.insert(productSnapshots).values({
    id: crypto.randomUUID(),
    projectId: forProject,
    productId,
    title,
    fingerprint: `fp-${productId}`,
  });
}

async function makeGoldenTask(
  forProject: string,
  forQuery: string,
  productId: string,
  grade: number,
  opts: { active?: number; useCount?: number; createdAt?: Date } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id,
    projectId: forProject,
    queryId: forQuery,
    productId,
    grade,
    rationale: `rationale-${id}`,
    active: opts.active ?? 1,
    ...(opts.useCount !== undefined ? { useCount: opts.useCount } : {}),
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
  });
  return id;
}

/** Pair ids of a round in the same ascending order the dispatcher must use. */
async function pairIdsInDispatchOrder(roundId: string): Promise<string[]> {
  const db = createDb(env as Env);
  const rows = await db
    .select({ id: pairs.id })
    .from(pairs)
    .where(eq(pairs.roundId, roundId))
    .orderBy(asc(pairs.id));
  return rows.map((r) => r.id);
}

function collectKeys(value: unknown, into: Set<string>): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    into.add(key);
    collectKeys(nested, into);
  }
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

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

  const adminRows = await db
    .select({ tenantId: users.tenantId })
    .from(users)
    .where(eq(users.email, "admin@example.com"));
  tenantId = adminRows[0].tenantId;

  const created = await SELF.fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ name: "task-target" }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { id: string }).id;

  const q = await SELF.fetch(`${BASE}/api/projects/${projectId}/queries/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ format: "csv", content: "text\ncoffee maker\n" }),
  });
  expect(q.status).toBe(201);

  // M4: dispatch requires a rater membership AND a qualified
  // qualification row for the project.
  const a = await makeQualifiedRater(db, env.SESSIONS, {
    email: "a@example.com",
    tenantId,
    projectId,
  });
  userIdA = a.userId;
  cookieA = a.cookie;
  cookieB = (
    await makeQualifiedRater(db, env.SESSIONS, {
      email: "b@example.com",
      tenantId,
      projectId,
    })
  ).cookie;
  cookieC = (
    await makeQualifiedRater(db, env.SESSIONS, {
      email: "c@example.com",
      tenantId,
      projectId,
    })
  ).cookie;

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = (await makeUser("other@example.com", "tenant_admin", otherTenantId)).cookie;
});

describe("GET /api/projects/:id/tasks/next", () => {
  it("returns 401 without a session and 404 for another tenant's project", async () => {
    const anon = await fetchNext("");
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: "unauthorized" });

    const other = await fetchNext(otherTenantCookie);
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: "not_found" });
  });

  it("double-blind dispatch: A and B share a pair, C gets the other, then exhaustion", async () => {
    const roundId = await createStartedRound("Dispatch Round", ["p1", "p2"]);
    const [firstPair, secondPair] = await pairIdsInDispatchOrder(roundId);
    const db = createDb(env as Env);

    // A claims the first pair in dispatch order.
    const a1 = await fetchNext(cookieA);
    expect(a1.status).toBe(200);
    const taskA1 = ((await a1.json()) as TaskBody).task!;
    expect(taskA1.pair.id).toBe(firstPair);

    // Double-blind: B gets the SAME pair (two independent judgments).
    const b1 = await fetchNext(cookieB);
    expect(b1.status).toBe(200);
    const taskB1 = ((await b1.json()) as TaskBody).task!;
    expect(taskB1.pair.id).toBe(firstPair);

    // C cannot get the saturated pair; gets the second pair instead.
    const c1 = await fetchNext(cookieC);
    expect(c1.status).toBe(200);
    const taskC1 = ((await c1.json()) as TaskBody).task!;
    expect(taskC1.pair.id).not.toBe(firstPair);
    expect(taskC1.pair.id).toBe(secondPair);

    // A's next task is a DIFFERENT pair from A's first.
    const a2 = await fetchNext(cookieA);
    expect(a2.status).toBe(200);
    const taskA2 = ((await a2.json()) as TaskBody).task!;
    expect(taskA2.pair.id).not.toBe(firstPair);
    expect(taskA2.pair.id).toBe(secondPair);

    // Every pair now has exactly 2 assignments; nothing left.
    const exhausted = await fetchNext(cookieB);
    expect(exhausted.status).toBe(200);
    expect(await exhausted.json()).toEqual({ task: null });

    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.pairId, firstPair));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.kind)).toEqual(["initial", "initial"]);
    // seq reflects claim order on the pair.
    expect(rows.map((r) => r.seq).sort()).toEqual([1, 2]);
    expect(rows.every((r) => r.status === "assigned")).toBe(true);
  });

  it("dispatches only one human assignment when a pair requires one human vote", async () => {
    const isolatedProject = await createProject("One Human Vote Project");
    const a = await makeQualifiedRater(db, env.SESSIONS, {
      email: "one-vote-a@example.com",
      tenantId,
      projectId: isolatedProject,
    });
    const b = await makeQualifiedRater(db, env.SESSIONS, {
      email: "one-vote-b@example.com",
      tenantId,
      projectId: isolatedProject,
    });
    const roundId = await createStartedRound(
      "One Human Vote Round",
      ["one-human-vote-product"],
      isolatedProject,
    );
    const [pairId] = await pairIdsInDispatchOrder(roundId);
    await db.update(pairs).set({ humanVotesRequired: 1 }).where(eq(pairs.id, pairId));

    // Concurrent claims exercise both candidate selection and the atomic
    // INSERT guard: exactly one rater may claim the pair.
    const responses = await Promise.all([
      fetchNext(a.cookie, isolatedProject),
      fetchNext(b.cookie, isolatedProject),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const bodies = (await Promise.all(responses.map((r) => r.json()))) as TaskBody[];
    const tasks = bodies.flatMap((body) => (body.task ? [body.task] : []));
    expect(tasks).toHaveLength(1);
    expect(tasks[0].pair.id).toBe(pairId);

    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.pairId, pairId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "initial", seq: 1, status: "assigned" });
  });

  it("headerless concurrent GETs never double-claim the same pair", async () => {
    await createStartedRound("Race Round", ["pr1", "pr2"]);
    const { userId, cookie } = await makeQualifiedRater(db, env.SESSIONS, {
      email: "e@example.com",
      tenantId,
      projectId,
    });

    const [r1, r2] = await Promise.all([fetchNext(cookie), fetchNext(cookie)]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const rows = await db
      .select({ pairId: assignments.pairId })
      .from(assignments)
      .where(eq(assignments.userId, userId));
    // Whatever the delivery timing, the (pair_id, user_id) unique index
    // guarantees at most one assignment per pair for this user.
    expect(new Set(rows.map((r) => r.pairId)).size).toBe(rows.length);
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  it("serves the full payload shape and leaks no judge identity (field scan)", async () => {
    await createStartedRound("Shape Round", ["ps1"]);
    const res = await fetchNext(cookieA);
    expect(res.status).toBe(200);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();

    // The task may come from any rating round of the project (dispatch
    // order is global pair-id order), so derive expectations from the DB.
    const db = createDb(env as Env);
    const rows = await db
      .select({ pair: pairs, queryText: queries.text, snapshot: productSnapshots })
      .from(pairs)
      .innerJoin(queries, eq(pairs.queryId, queries.id))
      .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
      .where(eq(pairs.id, task!.pair.id));
    expect(rows).toHaveLength(1);
    const { pair, queryText, snapshot } = rows[0];

    expect(task!.pair.rank).toBe(pair.rank);
    expect(task!.query).toEqual({ text: queryText });
    expect(task!.product).toEqual({
      title: snapshot.title,
      category: snapshot.category,
      image_url: snapshot.imageUrl,
      price: snapshot.price,
      // The API serves the stored JSON-text attrs column as a parsed object.
      attrs: snapshot.attrs ? (JSON.parse(snapshot.attrs) as Record<string, unknown>) : null,
    });
    expect(task!.grading).toEqual({ levels: 4 });
    expect(typeof task!.assignment_id).toBe("string");

    const keys = new Set<string>();
    collectKeys(task, keys);
    expect(keys).toEqual(
      new Set([
        "assignment_id",
        "pair",
        "id",
        "rank",
        "query",
        "text",
        "product",
        "title",
        "category",
        "image_url",
        "price",
        "attrs",
        "grading",
        "levels",
      ]),
    );
    for (const forbidden of ["judge_id", "user_id", "judgeId", "userId"]) {
      expect(keys.has(forbidden)).toBe(false);
    }
  });

  it("does not dispatch from a non-rating round or a non-pending/rating pair", async () => {
    // Fresh project so no other round's pairs can be claimed.
    const ineligibleProjectId = await createProject("Ineligible Project");
    // Qualification is per project: A must qualify here too.
    await qualifyRater(db, ineligibleProjectId, userIdA);

    const queryId = (
      await db
        .select({ id: queries.id })
        .from(queries)
        .where(eq(queries.projectId, ineligibleProjectId))
        .limit(1)
    )[0].id;

    // One snapshot row satisfies both pairs' FK constraints.
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId: ineligibleProjectId,
      productId: "px1",
      title: "Product px1",
      fingerprint: "fp-px1",
    });

    // Pair in a DRAFT round (status != rating) must not dispatch.
    const draftRoundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: draftRoundId,
      projectId: ineligibleProjectId,
      name: "Draft Round",
      status: "draft",
    });
    await db.insert(pairs).values({
      id: crypto.randomUUID(),
      roundId: draftRoundId,
      queryId,
      productId: "px1",
      snapshotId,
      rank: 1,
      status: "pending",
    });

    // Pair with status 'arbitration' in a RATING round must not dispatch.
    const ratingRoundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: ratingRoundId,
      projectId: ineligibleProjectId,
      name: "Rating Round",
      status: "rating",
    });
    await db.insert(pairs).values({
      id: crypto.randomUUID(),
      roundId: ratingRoundId,
      queryId,
      productId: "px1",
      snapshotId,
      rank: 2,
      status: "arbitration",
    });

    const res = await fetchNext(cookieA, ineligibleProjectId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ task: null });

    const claimed = await db
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(pairs, eq(assignments.pairId, pairs.id))
      .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
      .where(eq(evalRounds.projectId, ineligibleProjectId));
    expect(claimed).toHaveLength(0);
  });

  it("returns task:null when a project has no rating pairs", async () => {
    // Fresh project: no rounds, no pairs at all.
    const emptyProjectId = await createProject("Empty Project");
    await qualifyRater(db, emptyProjectId, userIdA);

    const res = await fetchNext(cookieA, emptyProjectId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ task: null });
  });

  it("round-trips JSONL object attrs: stored as JSON text, served as a parsed object", async () => {
    // Fresh project so this round is the only dispatch source.
    const attrsProjectId = await createProject("Attrs Project");
    await qualifyRater(db, attrsProjectId, userIdA);

    const round = await SELF.fetch(`${BASE}/api/projects/${attrsProjectId}/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "Attrs Round" }),
    });
    expect(round.status).toBe(201);
    const attrsRoundId = ((await round.json()) as { round: { id: string } }).round.id;

    const imported = await SELF.fetch(`${BASE}/api/rounds/${attrsRoundId}/import-results`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        format: "jsonl",
        content: [
          '{"query":"coffee maker","product_id":"pa1","title":"Attrs Product","rank":1,"attrs":{"color":"黑色","brand":"XX"}}',
        ].join("\n"),
      }),
    });
    expect(imported.status).toBe(201);

    // The inventory column holds valid JSON text (not "[object Object]").
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, attrsRoundId));
    expect(snapshots).toHaveLength(1);
    expect(typeof snapshots[0].attrs).toBe("string");
    expect(JSON.parse(snapshots[0].attrs!)).toEqual({ color: "黑色", brand: "XX" });

    const started = await SELF.fetch(`${BASE}/api/rounds/${attrsRoundId}/start`, {
      method: "POST",
      headers: { cookie: adminCookie },
    });
    expect(started.status).toBe(200);

    const res = await fetchNext(cookieA, attrsProjectId);
    expect(res.status).toBe(200);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();
    expect(task!.product.title).toBe("Attrs Product");
    expect(task!.product.attrs).toEqual({ color: "黑色", brand: "XX" });
  });

});

describe("GET /api/projects/:id/tasks/next — M4 qualification gate", () => {
  it("returns 403 for tenant users without a rater/admin/PM membership", async () => {
    const arb = await makeUser("gate-arbitrator@example.com", "arbitrator", tenantId);
    const res = await fetchNext(arb.cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });

    const loner = await makeUser("gate-loner@example.com", null, tenantId);
    const res2 = await fetchNext(loner.cookie);
    expect(res2.status).toBe(403);
    expect(await res2.json()).toEqual({ error: "forbidden" });
  });

  it("returns { task: null, qualification: 'required' } for an unqualified member with pairs available", async () => {
    const gateProjectId = await createProject("Gate Required Project");
    await createStartedRound("Gate Required Round", ["gr1"], gateProjectId);
    const rater = await makeUser("gate-required@example.com", "rater", tenantId);

    const res = await fetchNext(rater.cookie, gateProjectId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ task: null, qualification: "required" });

    // Nothing was claimed.
    const claimed = await db
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(pairs, eq(assignments.pairId, pairs.id))
      .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
      .where(eq(evalRounds.projectId, gateProjectId));
    expect(claimed).toHaveLength(0);
  });

  it("returns { task: null, qualification: 'suspended' } for a suspended rater", async () => {
    const gateProjectId = await createProject("Gate Suspended Project");
    await createStartedRound("Gate Suspended Round", ["gs1"], gateProjectId);
    const rater = await makeUser("gate-suspended@example.com", "rater", tenantId);
    await db.insert(raterQualifications).values({
      id: crypto.randomUUID(),
      projectId: gateProjectId,
      userId: rater.userId,
      status: "suspended",
      suspendedAt: new Date(),
      suspendReason: "consecutive",
    });

    const res = await fetchNext(rater.cookie, gateProjectId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ task: null, qualification: "suspended" });
  });

  it("does not exempt tenant_admin from the exam requirement", async () => {
    const gateProjectId = await createProject("Gate Admin Project");
    await createStartedRound("Gate Admin Round", ["ga1"], gateProjectId);

    const before = await fetchNext(adminCookie, gateProjectId);
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({ task: null, qualification: "required" });

    const adminRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    await qualifyRater(db, gateProjectId, adminRows[0].id);

    const after = await fetchNext(adminCookie, gateProjectId);
    expect(after.status).toBe(200);
    const body = (await after.json()) as TaskBody;
    expect(body.task).not.toBeNull();
  });
});

describe("GET /api/projects/:id/tasks/next — M4 golden mixing", () => {
  it("serves a golden task under mixRatio=1 with a response shape identical to a normal task", async () => {
    const mixProjectId = await createProject("Golden Mix Project", { goldenMixRatio: 1 });
    const mixRoundId = await createStartedRound("Mix Round", ["gm1"], mixProjectId);
    const mixQueryId = await queryIdOf(mixProjectId);
    await insertSnapshot(mixProjectId, "gg1", "Golden Product");
    const goldenId = await makeGoldenTask(mixProjectId, mixQueryId, "gg1", 3);

    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "mix-rater@example.com",
      tenantId,
      projectId: mixProjectId,
    });

    const res = await fetchNext(rater.cookie, mixProjectId);
    expect(res.status).toBe(200);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();

    // The assignment is a golden one bound to the golden task, not a pair.
    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, task!.assignment_id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "golden",
      pairId: null,
      goldenTaskId: goldenId,
      userId: rater.userId,
      roundId: mixRoundId,
    });

    // Content comes from the golden task's query and latest product snapshot.
    expect(task!.query).toEqual({ text: "coffee maker" });
    expect(task!.product.title).toBe("Golden Product");

    // Review Focus 1: the recursive key set is identical to a normal task's.
    const normalProjectId = await createProject("Normal Shape Project");
    await createStartedRound("Normal Shape Round", ["nm1"], normalProjectId);
    await qualifyRater(db, normalProjectId, rater.userId);
    const normalRes = await fetchNext(rater.cookie, normalProjectId);
    const normalTask = ((await normalRes.json()) as TaskBody).task;
    expect(normalTask).not.toBeNull();

    const goldenKeys = new Set<string>();
    collectKeys(task, goldenKeys);
    const normalKeys = new Set<string>();
    collectKeys(normalTask, normalKeys);
    expect(goldenKeys).toEqual(normalKeys);

    for (const forbidden of [
      "kind",
      "grade",
      "rationale",
      "golden_task_id",
      "goldenTaskId",
      "use_count",
      "useCount",
      "correct",
    ]) {
      expect(goldenKeys.has(forbidden)).toBe(false);
    }
  });

  it("never serves golden tasks under mixRatio=0", async () => {
    const zeroProjectId = await createProject("Golden Zero Project", { goldenMixRatio: 0 });
    await createStartedRound("Zero Round", ["gz1"], zeroProjectId);
    const zeroQueryId = await queryIdOf(zeroProjectId);
    await makeGoldenTask(zeroProjectId, zeroQueryId, "gzg1", 2);

    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "zero-rater@example.com",
      tenantId,
      projectId: zeroProjectId,
    });

    const res = await fetchNext(rater.cookie, zeroProjectId);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();
    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, task!.assignment_id));
    expect(rows[0].kind).toBe("initial");
    expect(rows[0].pairId).not.toBeNull();
    expect(rows[0].goldenTaskId).toBeNull();
  });

  it("falls back to normal dispatch when the only golden task was answered within 30 days", async () => {
    const fallbackProjectId = await createProject("Golden Fallback Project", {
      goldenMixRatio: 1,
    });
    await createStartedRound("Fallback Round", ["gf1"], fallbackProjectId);
    const fallbackQueryId = await queryIdOf(fallbackProjectId);
    const goldenId = await makeGoldenTask(fallbackProjectId, fallbackQueryId, "gfg1", 2);

    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "fallback-rater@example.com",
      tenantId,
      projectId: fallbackProjectId,
    });

    // Recent in_task result for this user on the only golden task.
    await db.insert(goldenResults).values({
      id: crypto.randomUUID(),
      goldenTaskId: goldenId,
      userId: rater.userId,
      grade: 2,
      correct: 1,
      context: "in_task",
    });

    const res = await fetchNext(rater.cookie, fallbackProjectId);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();
    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, task!.assignment_id));
    expect(rows[0].kind).toBe("initial");
    expect(rows[0].pairId).not.toBeNull();
  });

  it("serves a golden task again once the previous result is older than 30 days", async () => {
    const staleProjectId = await createProject("Golden Stale Project", { goldenMixRatio: 1 });
    await createStartedRound("Stale Round", ["gst1"], staleProjectId);
    const staleQueryId = await queryIdOf(staleProjectId);
    const goldenId = await makeGoldenTask(staleProjectId, staleQueryId, "gstg1", 2);

    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "stale-rater@example.com",
      tenantId,
      projectId: staleProjectId,
    });

    const thirtyOneDaysAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await db.insert(goldenResults).values({
      id: crypto.randomUUID(),
      goldenTaskId: goldenId,
      userId: rater.userId,
      grade: 2,
      correct: 1,
      context: "in_task",
      createdAt: thirtyOneDaysAgo,
    });

    const res = await fetchNext(rater.cookie, staleProjectId);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();
    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, task!.assignment_id));
    expect(rows[0].kind).toBe("golden");
    expect(rows[0].goldenTaskId).toBe(goldenId);
  });

  it("prefers the active golden task with the lowest use_count", async () => {
    const orderProjectId = await createProject("Golden Order Project", { goldenMixRatio: 1 });
    await createStartedRound("Order Round", ["go1"], orderProjectId);
    const orderQueryId = await queryIdOf(orderProjectId);
    const older = new Date(1_700_000_000_000);
    const newer = new Date(1_800_000_000_000);
    // Created earlier but used more often → the low-use task wins.
    await makeGoldenTask(orderProjectId, orderQueryId, "gog1", 2, {
      useCount: 5,
      createdAt: older,
    });
    const lowUseId = await makeGoldenTask(orderProjectId, orderQueryId, "gog2", 3, {
      useCount: 1,
      createdAt: newer,
    });
    // Inactive tasks are never served, even with use_count 0.
    await makeGoldenTask(orderProjectId, orderQueryId, "gog3", 1, {
      active: 0,
      useCount: 0,
      createdAt: older,
    });

    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "order-rater@example.com",
      tenantId,
      projectId: orderProjectId,
    });

    const res = await fetchNext(rater.cookie, orderProjectId);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();
    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, task!.assignment_id));
    expect(rows[0].kind).toBe("golden");
    expect(rows[0].goldenTaskId).toBe(lowUseId);
  });
});

describe("GET /api/projects/:id/my/assignments", () => {
  let myProject = "";
  let raterA: { userId: string; cookie: string };
  let raterB: { userId: string; cookie: string };
  let a1 = ""; // pair initial, submitted (oldest)
  let a2 = ""; // pair resample, assigned
  let a3 = ""; // golden, submitted (newest)
  let pair1 = "";
  const t1 = new Date("2026-11-01T08:00:00Z");
  const t2 = new Date("2026-11-02T08:00:00Z");
  const t3 = new Date("2026-11-03T08:00:00Z");

  interface MyRow {
    assignment_id: string;
    status: string;
    source: string;
    query_text: string;
    product_title: string | null;
    grade: number | null;
    reason: string | null;
    assigned_at: string;
    submitted_at: string | null;
  }

  async function fetchMine(
    cookie: string,
    qs: string = "",
  ): Promise<{ status: number; body: { assignments: MyRow[]; total: number } }> {
    const res = await SELF.fetch(`${BASE}/api/projects/${myProject}/my/assignments${qs}`, {
      headers: { cookie },
    });
    return { status: res.status, body: (await res.json()) as { assignments: MyRow[]; total: number } };
  }

  beforeAll(async () => {
    myProject = await createProject("my-records");
    raterA = await makeUser("myrec-a@example.com", "rater", tenantId);
    raterB = await makeUser("myrec-b@example.com", "rater", tenantId);

    const roundId = await createStartedRound("myrec round", ["myrec-1", "myrec-2"], myProject);
    const pairIds = await pairIdsInDispatchOrder(roundId);
    pair1 = pairIds[0];
    const pair2 = pairIds[1];

    a1 = crypto.randomUUID();
    await db.insert(assignments).values({
      id: a1,
      pairId: pair1,
      userId: raterA.userId,
      kind: "initial",
      seq: 1,
      status: "submitted",
      assignedAt: t1,
      submittedAt: t1,
    });
    await db.insert(judgments).values({
      id: crypto.randomUUID(),
      pairId: pair1,
      assignmentId: a1,
      source: "human",
      grade: 3,
      reason: "标题与查询完全匹配",
      judgeId: raterA.userId,
    });

    a2 = crypto.randomUUID();
    await db.insert(assignments).values({
      id: a2,
      pairId: pair2,
      userId: raterA.userId,
      kind: "resample",
      seq: 1,
      status: "assigned",
      assignedAt: t2,
    });

    const goldenProductId = "myrec-gold";
    await insertSnapshot(myProject, goldenProductId, "Gold Product");
    const gt = await makeGoldenTask(myProject, await queryIdOf(myProject), goldenProductId, 2);
    a3 = crypto.randomUUID();
    await db.insert(assignments).values({
      id: a3,
      pairId: null,
      userId: raterA.userId,
      kind: "golden",
      seq: 1,
      status: "submitted",
      assignedAt: t3,
      submittedAt: t3,
      goldenTaskId: gt,
    });
    await db.insert(goldenResults).values({
      id: crypto.randomUUID(),
      goldenTaskId: gt,
      userId: raterA.userId,
      assignmentId: a3,
      grade: 1,
      reason: "边缘相关：类目相近但关键属性不符",
      correct: 0,
      context: "in_task",
    });

    // Another rater's rows must never leak into A's history.
    await db.insert(assignments).values({
      id: crypto.randomUUID(),
      pairId: pair1,
      userId: raterB.userId,
      kind: "initial",
      seq: 1,
      status: "submitted",
      assignedAt: t2,
      submittedAt: t2,
    });
  });

  it("returns only the caller's assignments, newest first", async () => {
    const { status, body } = await fetchMine(raterA.cookie);
    expect(status).toBe(200);
    expect(body.total).toBe(3);
    expect(body.assignments.map((r) => r.assignment_id)).toEqual([a3, a2, a1]);

    const first = body.assignments[2];
    const expectedTitle = (
      await db
        .select({ title: productSnapshots.title })
        .from(pairs)
        .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
        .where(eq(pairs.id, pair1))
        .limit(1)
    )[0].title;
    expect(first).toMatchObject({
      status: "submitted",
      source: "initial",
      query_text: "coffee maker",
      product_title: expectedTitle,
      grade: 3,
      reason: "标题与查询完全匹配",
    });

    const asB = await fetchMine(raterB.cookie);
    expect(asB.body.total).toBe(1);
    expect(asB.body.assignments[0].assignment_id).not.toBe(a1);
  });

  it("folds golden rows into source=initial with grade and reason from golden_results, no correct field", async () => {
    const { body } = await fetchMine(raterA.cookie);
    const golden = body.assignments.find((r) => r.assignment_id === a3)!;
    expect(golden.source).toBe("initial");
    expect(golden.grade).toBe(1);
    // Low grades must carry the submitted reason — a null reason here would
    // make golden probes perfectly classifiable (pair rows require reasons
    // below grade 2).
    expect(golden.reason).toBe("边缘相关：类目相近但关键属性不符");
    expect(golden.product_title).toBe("Gold Product");

    const keys = new Set<string>();
    collectKeys(body, keys);
    expect(keys.has("correct")).toBe(false);
    expect(keys.has("kind")).toBe(false);
  });

  it("paginates across the pair+golden union without gaps or duplicates", async () => {
    const page1 = await fetchMine(raterA.cookie, "?limit=2&offset=0");
    const page2 = await fetchMine(raterA.cookie, "?limit=2&offset=2");
    expect(page1.body.total).toBe(3);
    expect(page1.body.assignments.map((r) => r.assignment_id)).toEqual([a3, a2]);
    expect(page2.body.assignments.map((r) => r.assignment_id)).toEqual([a1]);
  });

  it("filters by status on both sources", async () => {
    const submitted = await fetchMine(raterA.cookie, "?status=submitted");
    expect(submitted.body.assignments.map((r) => r.assignment_id)).toEqual([a3, a1]);
    const assigned = await fetchMine(raterA.cookie, "?status=assigned");
    expect(assigned.body.assignments.map((r) => r.assignment_id)).toEqual([a2]);
  });
});
