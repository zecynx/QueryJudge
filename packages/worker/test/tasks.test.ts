/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import { createDb } from "../src/db/client";
import {
  assignments,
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
      attrs: string | null;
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

  it("same idempotency key: concurrent same-user GETs claim exactly one task", async () => {
    const roundId = await createStartedRound("Concurrent Round", ["pc1", "pc2"]);
    const { userId, cookie } = await makeUser("d@example.com", "rater", tenantId);

    // Two GETs sharing one Idempotency-Key (client retry / double-fire):
    // both receive the same claim, exactly one assignment is created.
    const [r1, r2] = await Promise.all([
      fetchNext(cookie, projectId, { "idempotency-key": "batch-1" }),
      fetchNext(cookie, projectId, { "idempotency-key": "batch-1" }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const body1 = (await r1.json()) as TaskBody;
    const body2 = (await r2.json()) as TaskBody;
    expect(body1.task).not.toBeNull();
    expect(body2).toEqual(body1);

    const db = createDb(env as Env);
    const rows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0].pairId).toBe((await pairIdsInDispatchOrder(roundId))[0]);

    // A later retry with the same key replays the same task, no new claim.
    const retry = await fetchNext(cookie, projectId, { "idempotency-key": "batch-1" });
    expect(await retry.json()).toEqual(body1);
    const after = await db
      .select({ id: assignments.id })
      .from(assignments)
      .where(eq(assignments.userId, userId));
    expect(after).toHaveLength(1);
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
      attrs: snapshot.attrs,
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

});
