/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import { createDb } from "../src/db/client";
import {
  assignments,
  evalRounds,
  memberships,
  pairs,
  productSnapshots,
  queries,
  tenants,
  users,
  type MembershipRole,
} from "../src/db/schema";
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

const BASE = "http://example.com";

let projectId = "";
let tenantId = "";
let adminCookie: string;
let cookieA: string;
let cookieB: string;
let cookieC: string;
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

async function makeUser(email: string, role: MembershipRole, forTenant: string) {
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
  return { userId, cookie: `re_session=${token}` };
}

/** Creates a round with one pair per product id and starts it (status=rating). */
async function createStartedRound(name: string, productIds: string[]): Promise<string> {
  const created = await SELF.fetch(`${BASE}/api/projects/${projectId}/rounds`, {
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

  cookieA = (await makeUser("a@example.com", "rater", tenantId)).cookie;
  cookieB = (await makeUser("b@example.com", "rater", tenantId)).cookie;
  cookieC = (await makeUser("c@example.com", "rater", tenantId)).cookie;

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

  it("headerless concurrent GETs never double-claim the same pair", async () => {
    await createStartedRound("Race Round", ["pr1", "pr2"]);
    const { userId, cookie } = await makeUser("e@example.com", "rater", tenantId);

    const [r1, r2] = await Promise.all([fetchNext(cookie), fetchNext(cookie)]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const db = createDb(env as Env);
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
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "Ineligible Project" }),
    });
    expect(created.status).toBe(201);
    const ineligibleProjectId = ((await created.json()) as { id: string }).id;

    const q = await SELF.fetch(`${BASE}/api/projects/${ineligibleProjectId}/queries/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ format: "csv", content: "text\ncoffee maker\n" }),
    });
    expect(q.status).toBe(201);

    const db = createDb(env as Env);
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
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "Empty Project" }),
    });
    expect(created.status).toBe(201);
    const emptyProjectId = ((await created.json()) as { id: string }).id;

    const res = await fetchNext(cookieA, emptyProjectId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ task: null });
  });

  it("round-trips JSONL object attrs: stored as JSON text, served as a parsed object", async () => {
    // Fresh project so this round is the only dispatch source.
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "Attrs Project" }),
    });
    expect(created.status).toBe(201);
    const attrsProjectId = ((await created.json()) as { id: string }).id;

    const q = await SELF.fetch(`${BASE}/api/projects/${attrsProjectId}/queries/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ format: "csv", content: "text\ncoffee maker\n" }),
    });
    expect(q.status).toBe(201);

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
    const db = createDb(env as Env);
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
