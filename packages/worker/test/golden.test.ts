/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type Database } from "../src/db/client";
import {
  evalRounds,
  goldenTasks,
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
import { finalizePair } from "@queryjudge/core/judging/finalize";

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

let db: Database;
let projectId = "";
let project2Id = "";
let queryId = ""; // project 1: "咖啡机"
let query2Id = ""; // project 2: "跑步机"

let adminCookie = "";
let pmCookie = "";
let raterCookie = "";
let arbitratorCookie = "";
let otherTenantCookie = "";

let finalizedPairId = ""; // project 1, finalized with an active grade-3 label
let ratingPairId = ""; // project 1, still rating
let finalizedNoLabelPairId = ""; // project 1, finalized but no active label
let otherProjectPairId = ""; // project 2

const OLDER = new Date(1_700_000_000_000);
const NEWER = new Date(1_800_000_000_000);

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<string> {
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

async function makeRound(forProject: string, name: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(evalRounds).values({ id, projectId: forProject, name });
  return id;
}

async function makeSnapshot(
  forProject: string,
  roundId: string,
  productId: string,
  title: string,
  capturedAt: Date,
  attrs: string | null = null,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id,
    projectId: forProject,
    productId,
    title,
    category: "appliance",
    imageUrl: `http://img/${productId}`,
    price: "9.99",
    attrs,
    fingerprint: `fp-${id}`,
    roundId,
    capturedAt,
  });
  return id;
}

async function makePair(
  forProject: string,
  roundId: string,
  forQuery: string,
  productId: string,
  snapshotId: string,
  status: "pending" | "rating" | "finalized",
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(pairs).values({
    id,
    roundId,
    queryId: forQuery,
    productId,
    snapshotId,
    rank: 1,
    status,
  });
  return id;
}

function fetchGolden(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}/api/projects/${projectId}/golden-tasks${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

function postGolden(cookie: string, body: unknown): Promise<Response> {
  return fetchGolden("", { method: "POST", cookie, body: JSON.stringify(body) });
}

function patchGolden(cookie: string, taskId: string, body: unknown): Promise<Response> {
  return fetchGolden(`/${taskId}`, {
    method: "PATCH",
    cookie,
    body: JSON.stringify(body),
  });
}

interface GoldenItem {
  id: string;
  query_text: string;
  product: {
    title: string;
    category: string | null;
    image_url: string | null;
    price: string | null;
    attrs: unknown;
  } | null;
  grade: number;
  rationale: string;
  use_count: number;
  active: boolean;
  created_at: string;
}

async function listItems(cookie: string): Promise<GoldenItem[]> {
  const res = await fetchGolden("", { cookie });
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: GoldenItem[] }).items;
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
  const tenantId = adminRows[0].tenantId;

  for (const name of ["golden-target", "other-project"]) {
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    if (name === "golden-target") {
      projectId = id;
    } else {
      project2Id = id;
    }
  }

  pmCookie = await makeUser("pm@example.com", "project_manager", tenantId);
  raterCookie = await makeUser("rater@example.com", "rater", tenantId);
  arbitratorCookie = await makeUser("arb@example.com", "arbitrator", tenantId);

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = await makeUser("other@example.com", "tenant_admin", otherTenantId);

  queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "咖啡机",
    hash: "hash-coffee",
  });
  query2Id = crypto.randomUUID();
  await db.insert(queries).values({
    id: query2Id,
    projectId: project2Id,
    text: "跑步机",
    hash: "hash-treadmill",
  });

  // p-1: two snapshots in different rounds; the later one must win.
  const snapRound1 = await makeRound(projectId, "snap-round-1");
  const snapRound2 = await makeRound(projectId, "snap-round-2");
  await makeSnapshot(projectId, snapRound1, "p-1", "Old Title", OLDER);
  await makeSnapshot(projectId, snapRound2, "p-1", "New Title", NEWER, '{"color":"black"}');

  // p-2: deliberately no snapshot (manual entry → product null).

  // p-3: finalized pair with an active grade-3 gold label.
  const pairRound = await makeRound(projectId, "pair-round");
  const p3Snapshot = await makeSnapshot(projectId, pairRound, "p-3", "Pair Product", NEWER);
  finalizedPairId = await makePair(projectId, pairRound, queryId, "p-3", p3Snapshot, "pending");
  await finalizePair(db, finalizedPairId, 3, "human");

  // p-4: pair still rating (not finalized).
  const p4Snapshot = await makeSnapshot(projectId, pairRound, "p-4", "Rating Product", NEWER);
  ratingPairId = await makePair(projectId, pairRound, queryId, "p-4", p4Snapshot, "rating");

  // p-5: finalized pair without any gold label (corrupt staging).
  const p5Snapshot = await makeSnapshot(projectId, pairRound, "p-5", "Labelless Product", NEWER);
  finalizedNoLabelPairId = await makePair(projectId, pairRound, queryId, "p-5", p5Snapshot, "finalized");

  // project 2 pair: out of scope for project 1's bank.
  const otherRound = await makeRound(project2Id, "other-round");
  const otherSnapshot = await makeSnapshot(project2Id, otherRound, "p-9", "Other Product", NEWER);
  otherProjectPairId = await makePair(project2Id, otherRound, query2Id, "p-9", otherSnapshot, "finalized");
});

describe("golden task bank API", () => {
  it("returns 401 without a session", async () => {
    const res = await fetchGolden("");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 403 for raters and arbitrators", async () => {
    for (const cookie of [raterCookie, arbitratorCookie]) {
      const list = await fetchGolden("", { cookie });
      expect(list.status).toBe(403);
      expect(await list.json()).toEqual({ error: "forbidden" });

      const create = await postGolden(cookie, {
        query_id: queryId,
        product_id: "p-1",
        grade: 2,
        rationale: "r",
      });
      expect(create.status).toBe(403);

      const patch = await patchGolden(cookie, "any-id", { active: false });
      expect(patch.status).toBe(403);
    }
    // Nothing was created by the rejected attempts.
    expect(await listItems(adminCookie)).toHaveLength(0);
  });

  it("returns 404 for a project owned by another tenant", async () => {
    const list = await fetchGolden("", { cookie: otherTenantCookie });
    expect(list.status).toBe(404);
    expect(await list.json()).toEqual({ error: "not_found" });

    const create = await postGolden(otherTenantCookie, {
      query_id: queryId,
      product_id: "p-1",
      grade: 2,
      rationale: "r",
    });
    expect(create.status).toBe(404);
    expect(await create.json()).toEqual({ error: "not_found" });
  });

  it("lets a project manager create a task manually with the latest snapshot", async () => {
    const res = await postGolden(pmCookie, {
      query_id: queryId,
      product_id: "p-1",
      grade: 2,
      rationale: "  典型相关商品  ",
    });
    expect(res.status).toBe(201);
    const item = (await res.json()) as GoldenItem;
    expect(Object.keys(item).sort()).toEqual([
      "active",
      "created_at",
      "grade",
      "id",
      "product",
      "query_text",
      "rationale",
      "use_count",
    ]);
    expect(item).toMatchObject({
      query_text: "咖啡机",
      grade: 2,
      rationale: "典型相关商品",
      use_count: 0,
      active: true,
    });
    expect(typeof item.created_at).toBe("string");
    // The most recently captured snapshot wins, with attrs parsed as JSON.
    expect(item.product).toEqual({
      title: "New Title",
      category: "appliance",
      image_url: "http://img/p-1",
      price: "9.99",
      attrs: { color: "black" },
    });
  });

  it("returns product null for a manually entered product without snapshots", async () => {
    const res = await postGolden(adminCookie, {
      query_id: queryId,
      product_id: "p-2",
      grade: 1,
      rationale: "无快照手动入库",
    });
    expect(res.status).toBe(201);
    const item = (await res.json()) as GoldenItem;
    expect(item.product).toBeNull();

    const items = await listItems(adminCookie);
    const listed = items.find((i) => i.id === item.id)!;
    expect(listed.product).toBeNull();
    expect(listed.query_text).toBe("咖啡机");
  });

  it("rejects an out-of-range grade with 400", async () => {
    // The project uses the default grading config (levels: 4).
    for (const grade of [4, -1, 1.5, "2"]) {
      const res = await postGolden(adminCookie, {
        query_id: queryId,
        product_id: "p-1",
        grade,
        rationale: "r",
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_grade" });
    }
  });

  it("rejects a missing or blank rationale with 400", async () => {
    for (const rationale of [undefined, "", "   ", 42]) {
      const res = await postGolden(adminCookie, {
        query_id: queryId,
        product_id: "p-1",
        grade: 2,
        rationale,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "rationale_required" });
    }
  });

  it("rejects a query that belongs to another project with 404", async () => {
    const res = await postGolden(adminCookie, {
      query_id: query2Id,
      product_id: "p-1",
      grade: 2,
      rationale: "r",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("creates from a finalized pair, deriving query, product, and grade", async () => {
    const res = await postGolden(adminCookie, {
      from_pair_id: finalizedPairId,
      rationale: "定稿判定入库",
    });
    expect(res.status).toBe(201);
    const item = (await res.json()) as GoldenItem;
    expect(item).toMatchObject({
      query_text: "咖啡机",
      grade: 3, // from the active gold label, not user input
      rationale: "定稿判定入库",
      active: true,
    });
    expect(item.product).toMatchObject({ title: "Pair Product" });

    const stored = await db
      .select()
      .from(goldenTasks)
      .where(eq(goldenTasks.id, item.id));
    expect(stored[0]).toMatchObject({ queryId, productId: "p-3", grade: 3 });
  });

  it("still requires a rationale for the from_pair_id variant", async () => {
    const res = await postGolden(adminCookie, { from_pair_id: finalizedPairId });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "rationale_required" });
  });

  it("rejects from_pair_id when the pair is not finalized with 409", async () => {
    for (const pairId of [ratingPairId, finalizedNoLabelPairId]) {
      const res = await postGolden(adminCookie, {
        from_pair_id: pairId,
        rationale: "r",
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "pair_not_finalized" });
    }
  });

  it("rejects from_pair_id for a pair of another project with 404", async () => {
    const res = await postGolden(adminCookie, {
      from_pair_id: otherProjectPairId,
      rationale: "r",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("supports the full create → list → update → delist → relist flow", async () => {
    const created = await postGolden(adminCookie, {
      query_id: queryId,
      product_id: "p-1",
      grade: 0,
      rationale: "初始理由",
    });
    expect(created.status).toBe(201);
    const item = (await created.json()) as GoldenItem;

    const listed = (await listItems(adminCookie)).find((i) => i.id === item.id);
    expect(listed).toMatchObject({ rationale: "初始理由", active: true });

    const renamed = await patchGolden(adminCookie, item.id, { rationale: "更新后的理由" });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as GoldenItem).rationale).toBe("更新后的理由");

    const delisted = await patchGolden(adminCookie, item.id, { active: false });
    expect(delisted.status).toBe(200);
    expect(((await delisted.json()) as GoldenItem).active).toBe(false);
    // Delisted tasks stay listed (no DELETE; inactive keeps referential
    // integrity for golden_results).
    const afterDelist = (await listItems(adminCookie)).find((i) => i.id === item.id);
    expect(afterDelist).toMatchObject({ active: false, rationale: "更新后的理由" });

    const relisted = await patchGolden(adminCookie, item.id, {
      active: true,
      rationale: "再次上架",
    });
    expect(relisted.status).toBe(200);
    const finalItem = (await relisted.json()) as GoldenItem;
    expect(finalItem).toMatchObject({ active: true, rationale: "再次上架" });
  });

  it("returns 404 when patching an unknown task", async () => {
    const res = await patchGolden(adminCookie, crypto.randomUUID(), { active: false });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("rejects invalid PATCH bodies", async () => {
    const created = await postGolden(adminCookie, {
      query_id: queryId,
      product_id: "p-1",
      grade: 2,
      rationale: "r",
    });
    const item = (await created.json()) as GoldenItem;

    const blank = await patchGolden(adminCookie, item.id, { rationale: "  " });
    expect(blank.status).toBe(400);
    expect(await blank.json()).toEqual({ error: "rationale_required" });

    const badActive = await patchGolden(adminCookie, item.id, { active: 1 });
    expect(badActive.status).toBe(400);
    expect(await badActive.json()).toEqual({ error: "invalid_request" });

    const empty = await patchGolden(adminCookie, item.id, {});
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "invalid_request" });
  });
});
