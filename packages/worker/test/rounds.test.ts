/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb } from "../src/db/client";
import {
  evalRounds,
  fetchJobs,
  goldLabels,
  judgments,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  querySetMembers,
  querySets,
  searchSources,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { app } from "../src/index";
import { setConsumerFetchImpl } from "@queryjudge/core/judging/fetch-consumer";
import { finalizePair } from "@queryjudge/core/judging/finalize";
import { productFingerprint } from "@queryjudge/core/judging/fingerprint";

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
const FIVE_MB = 5 * 1024 * 1024;

let projectId = "";
let tenantId = "";
let adminCookie: string;
let raterCookie: string;
let otherTenantCookie: string;

/** CSV: 3 valid rows, 1 in-file duplicate, 1 unknown query,
 * 1 row missing product_id, 1 row missing title. */
const RESULTS_CSV = `query,product_id,title,category,image_url,price,rank,attrs
coffee maker,p1,Coffee Maker 2000,kitchen,http://img/p1.jpg,¥299,1,"{""brand"":""acme""}"
coffee maker,p1,Coffee Maker 2000,kitchen,http://img/p1.jpg,¥299,3,{"brand":"acme"}
coffee maker,p2,Tea Pot,kitchen,http://img/p2.jpg,128.50,2,
unknown query xyz,p9,Mystery Thing,misc,http://img/p9.jpg,10,1,
coffee maker,,No Product,kitchen,http://img/x.jpg,10,1,
coffee maker,p3,,kitchen,http://img/p3.jpg,10,1,
running shoes,p4,Trail Runner,sports,http://img/p4.jpg,¥599,1,{"size":"42"}
`;

async function fetchProjectRounds(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}/api/projects/${projectId}/rounds${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

function createRound(cookie: string, body: unknown): Promise<Response> {
  return fetchProjectRounds("", {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

function fetchRound(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}/api/rounds${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

function importResults(roundId: string, cookie: string, body: unknown): Promise<Response> {
  return fetchRound(`/${roundId}/import-results`, {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

function startRound(roundId: string, cookie: string): Promise<Response> {
  return fetchRound(`/${roundId}/start`, { method: "POST", cookie });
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
    body: JSON.stringify({ name: "round-target" }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { id: string }).id;

  // Query library the results will be matched against.
  const q = await SELF.fetch(`${BASE}/api/projects/${projectId}/queries/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({
      format: "csv",
      content: "text\ncoffee maker\nrunning shoes\nyoga mat\n",
    }),
  });
  expect(q.status).toBe(201);

  raterCookie = await makeUser("rater@example.com", "rater", tenantId);

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = await makeUser("other@example.com", "tenant_admin", otherTenantId);
});

describe("round creation", () => {
  it("returns 401 without a session", async () => {
    const res = await createRound("", { name: "Round 1" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 403 when a rater tries to create a round", async () => {
    const res = await createRound(raterCookie, { name: "Round 1" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("creates a draft round and returns 201 { round }", async () => {
    const res = await createRound(adminCookie, { name: "Round 1" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { round: Record<string, unknown> };
    expect(body.round).toMatchObject({
      name: "Round 1",
      status: "draft",
      projectId,
    });
    expect(typeof body.round.id).toBe("string");
  });

  it("returns 400 for a missing or empty name", async () => {
    const missing = await createRound(adminCookie, {});
    expect(missing.status).toBe(400);
    const empty = await createRound(adminCookie, { name: "" });
    expect(empty.status).toBe(400);
  });

  it("returns 404 for a project owned by another tenant", async () => {
    const res = await fetchProjectRounds("", {
      method: "POST",
      cookie: otherTenantCookie,
      body: JSON.stringify({ name: "Nope" }),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("round list", () => {
  it("lists rounds with per-status pair counts", async () => {
    await createRound(adminCookie, { name: "Round 2" });
    const res = await fetchProjectRounds("", { cookie: adminCookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      total: number;
      rounds: Array<{
        id: string;
        name: string;
        status: string;
        pairCounts: Record<string, number>;
      }>;
    };
    expect(body.total).toBe(2);
    expect(body.rounds).toHaveLength(2);
    const names = body.rounds.map((r) => r.name).sort();
    expect(names).toEqual(["Round 1", "Round 2"]);
    for (const round of body.rounds) {
      expect(round.pairCounts).toEqual({
        pending: 0,
        rating: 0,
        arbitration: 0,
        invalidated: 0,
        finalized: 0,
      });
    }
  });

  it("lets any tenant member read the list, but not other tenants", async () => {
    const rater = await fetchProjectRounds("", { cookie: raterCookie });
    expect(rater.status).toBe(200);

    const other = await fetchProjectRounds("", { cookie: otherTenantCookie });
    expect(other.status).toBe(404);
  });
});

describe("round basics", () => {
  it("GET /api/rounds/:id returns round basics for any tenant member", async () => {
    const created = await createRound(adminCookie, { name: "Basics Round" });
    expect(created.status).toBe(201);
    const { round } = (await created.json()) as { round: { id: string } };

    const res = await fetchRound(`/${round.id}`, { cookie: raterCookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: round.id,
      projectId,
      name: "Basics Round",
      status: "draft",
    });
  });

  it("GET /api/rounds/:id returns 404 for another tenant's round and 401 without a session", async () => {
    const created = await createRound(adminCookie, { name: "Basics Round 2" });
    const { round } = (await created.json()) as { round: { id: string } };

    const other = await fetchRound(`/${round.id}`, { cookie: otherTenantCookie });
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: "not_found" });

    const anon = await fetchRound(`/${round.id}`);
    expect(anon.status).toBe(401);
  });
});

describe("results import", () => {
  let roundId = "";

  it("imports a file larger than one SQL statement (D1's 100-variable cap)", async () => {
    // 20 products x (10 snapshot + 7 pair columns) spread over two tables:
    // without chunking, either insert exceeds D1's per-statement variable
    // limit and the import 500s.
    const created = await createRound(adminCookie, { name: "Bulk Import Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;
    const lines = ["query,product_id,title,rank"];
    for (let i = 0; i < 20; i++) {
      lines.push(`yoga mat,P-BULK-${i},Bulk Mat ${i},${i + 1}`);
    }
    const res = await importResults(id, adminCookie, {
      format: "csv",
      content: lines.join("\n"),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      pairs_created: 20,
      queries_unmatched: 0,
      invalid_rows: 0,
    });
  });

  it("imports CSV results with pairs, snapshots, and unmatched/invalid accounting", async () => {
    const created = await createRound(adminCookie, { name: "Import Round" });
    roundId = ((await created.json()) as { round: { id: string } }).round.id;

    const res = await importResults(roundId, adminCookie, {
      format: "csv",
      content: RESULTS_CSV,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      pairs_created: number;
      queries_unmatched: number;
      unmatched_samples: string[];
      invalid_rows: number;
      invalid_samples: Array<Record<string, string>>;
    };
    // 3 valid rows (duplicate p1 row dropped), 1 unknown query, 2 invalid.
    expect(body.pairs_created).toBe(3);
    expect(body.queries_unmatched).toBe(1);
    expect(body.unmatched_samples).toEqual(["unknown query xyz"]);
    expect(body.invalid_rows).toBe(2);
    expect(body.invalid_samples).toHaveLength(2);
    expect(body.invalid_samples.map((s) => s.product_id)).toEqual(["", "p3"]);
  });

  it("persists pairs with rank/status and snapshots with fingerprints", async () => {
    const db = createDb(env as Env);

    const roundPairs = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, roundId));
    expect(roundPairs).toHaveLength(3);
    expect(roundPairs.map((p) => p.status)).toEqual(["pending", "pending", "pending"]);

    const byProduct = new Map(roundPairs.map((p) => [p.productId, p]));
    expect(byProduct.get("p1")!.rank).toBe(1); // first occurrence wins
    expect(byProduct.get("p2")!.rank).toBe(2);
    expect(byProduct.get("p4")!.rank).toBe(1);

    // Every pair links to a snapshot belonging to this round.
    const snapshotIds = new Set(roundPairs.map((p) => p.snapshotId));
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, roundId));
    expect(snapshots).toHaveLength(3);
    expect(new Set(snapshots.map((s) => s.id))).toEqual(snapshotIds);

    const p1 = snapshots.find((s) => s.productId === "p1")!;
    expect(p1).toMatchObject({
      title: "Coffee Maker 2000",
      category: "kitchen",
      imageUrl: "http://img/p1.jpg",
      price: "¥299", // stored verbatim as text
    });
    expect(JSON.parse(p1.attrs!)).toEqual({ brand: "acme" });

    const expectedFingerprint = await productFingerprint(
      ["title", "category", "image_url", "price"],
      {
        title: "Coffee Maker 2000",
        category: "kitchen",
        image_url: "http://img/p1.jpg",
        price: "¥299",
      },
    );
    expect(p1.fingerprint).toBe(expectedFingerprint);
  });

  it("matches queries by normalized text hash like query import does", async () => {
    const created = await createRound(adminCookie, { name: "Hash Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;
    const res = await importResults(id, adminCookie, {
      format: "jsonl",
      content: [
        '{"query":"  Coffee   MAKER ","product_id":"p5","title":"Frother","rank":2}',
      ].join("\n"),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      pairs_created: 1,
      queries_unmatched: 0,
      invalid_rows: 0,
    });
  });

  it("imports JSONL results", async () => {
    const created = await createRound(adminCookie, { name: "Jsonl Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;
    const res = await importResults(id, adminCookie, {
      format: "jsonl",
      content: [
        '{"query":"yoga mat","product_id":"p6","title":"Pro Mat","price":199,"rank":1}',
        '{"query":"yoga mat","product_id":"p7","title":"Lite Mat","rank":2}',
      ].join("\n"),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      pairs_created: 2,
      queries_unmatched: 0,
      invalid_rows: 0,
    });
  });

  it("returns 413 when content exceeds 5MB by byte length", async () => {
    const created = await createRound(adminCookie, { name: "Big Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;
    const big = "汉".repeat(Math.ceil((FIVE_MB + 1) / 3));
    const res = await importResults(id, adminCookie, { format: "csv", content: big });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "file_too_large" });
  });

  it("returns 400 for malformed file content", async () => {
    const res = await importResults(roundId, adminCookie, {
      format: "jsonl",
      content: "not json\n",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_content" });
  });

  it("returns 404 for a round owned by another tenant", async () => {
    const res = await importResults(roundId, otherTenantCookie, {
      format: "csv",
      content: RESULTS_CSV,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("shares one snapshot when the same product appears under two queries", async () => {
    const created = await createRound(adminCookie, { name: "Shared Snapshot Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;

    const res = await importResults(id, adminCookie, {
      format: "jsonl",
      content: [
        '{"query":"coffee maker","product_id":"p10","title":"Shared Thing","rank":1}',
        '{"query":"running shoes","product_id":"p10","title":"Shared Thing","rank":2}',
      ].join("\n"),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ pairs_created: 2 });

    const db = createDb(env as Env);
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, id));
    expect(snapshots).toHaveLength(1);

    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, id));
    expect(roundPairs).toHaveLength(2);
    for (const pair of roundPairs) {
      expect(pair.snapshotId).toBe(snapshots[0].id);
    }
  });

  it("seeds a cross-query product's snapshot from its first row in file order", async () => {
    const created = await createRound(adminCookie, { name: "File Order Snapshot Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;

    // Product "fo-shared" first appears under "running shoes" (row 2), but
    // the "coffee maker" group is processed first (row 1). The M2
    // single-pass scan seeded the snapshot from row 2; query grouping must
    // preserve that exactly.
    const res = await importResults(id, adminCookie, {
      format: "jsonl",
      content: [
        '{"query":"coffee maker","product_id":"fo-a","title":"Product A","rank":1}',
        '{"query":"running shoes","product_id":"fo-shared","title":"Title From Row Two","category":"cat-row-two","rank":1}',
        '{"query":"coffee maker","product_id":"fo-shared","title":"Title From Row Three","category":"cat-row-three","rank":2}',
      ].join("\n"),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ pairs_created: 3 });

    const db = createDb(env as Env);
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, id));
    expect(snapshots).toHaveLength(2);
    const shared = snapshots.find((s) => s.productId === "fo-shared")!;
    expect(shared).toMatchObject({
      title: "Title From Row Two",
      category: "cat-row-two",
    });

    // The fingerprint is computed from the same file-order-first fields.
    const expectedFingerprint = await productFingerprint(
      ["title", "category", "image_url", "price"],
      {
        title: "Title From Row Two",
        category: "cat-row-two",
        image_url: "",
        price: "",
      },
    );
    expect(shared.fingerprint).toBe(expectedFingerprint);

    // Both cross-query pairs link the single shared snapshot.
    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, id));
    expect(roundPairs).toHaveLength(3);
    const sharedPairs = roundPairs.filter((p) => p.productId === "fo-shared");
    expect(sharedPairs).toHaveLength(2);
    for (const pair of sharedPairs) {
      expect(pair.snapshotId).toBe(shared.id);
    }
  });

  it("honors a non-default fingerprintFields config (e.g. title + attrs)", async () => {
    // Project configured (M1 PATCH API) to fingerprint title + attrs only.
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "Custom Fingerprint Project" }),
    });
    expect(created.status).toBe(201);
    const customProjectId = ((await created.json()) as { id: string }).id;

    const patched = await SELF.fetch(`${BASE}/api/projects/${customProjectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ fingerprintFields: ["title", "attrs"] }),
    });
    expect(patched.status).toBe(200);

    const q = await SELF.fetch(`${BASE}/api/projects/${customProjectId}/queries/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ format: "csv", content: "text\ncoffee maker\n" }),
    });
    expect(q.status).toBe(201);

    const customRound = await SELF.fetch(
      `${BASE}/api/projects/${customProjectId}/rounds`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({ name: "Fingerprint Round" }),
      },
    );
    expect(customRound.status).toBe(201);
    const customRoundId = ((await customRound.json()) as { round: { id: string } }).round.id;

    // Same title, different attrs: the attrs difference must show up in the
    // fingerprint even though category/image_url/price are ignored.
    const res = await importResults(customRoundId, adminCookie, {
      format: "jsonl",
      content: [
        '{"query":"coffee maker","product_id":"pf1","title":"Same Title","rank":1,"attrs":{"color":"red"}}',
        '{"query":"coffee maker","product_id":"pf2","title":"Same Title","rank":2,"attrs":{"color":"blue"}}',
      ].join("\n"),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ pairs_created: 2 });

    const db = createDb(env as Env);
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, customRoundId));
    expect(snapshots).toHaveLength(2);

    const byProduct = new Map(snapshots.map((s) => [s.productId, s]));
    const red = byProduct.get("pf1")!;
    const blue = byProduct.get("pf2")!;
    expect(red.attrs).toBe('{"color":"red"}');
    expect(blue.attrs).toBe('{"color":"blue"}');

    const expectedRed = await productFingerprint(["title", "attrs"], {
      title: "Same Title",
      attrs: '{"color":"red"}',
    });
    const expectedBlue = await productFingerprint(["title", "attrs"], {
      title: "Same Title",
      attrs: '{"color":"blue"}',
    });
    expect(red.fingerprint).toBe(expectedRed);
    expect(blue.fingerprint).toBe(expectedBlue);
    expect(red.fingerprint).not.toBe(blue.fingerprint);
  });

  it("re-imports into a draft round reusing an existing snapshot without crashing", async () => {
    const created = await createRound(adminCookie, { name: "Reimport Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;
    const db = createDb(env as Env);

    const first = await importResults(id, adminCookie, {
      format: "jsonl",
      content: [
        '{"query":"coffee maker","product_id":"p11","title":"Reusable Thing","rank":1}',
      ].join("\n"),
    });
    expect(first.status).toBe(201);

    // Second import: same product under a new query → new pair, existing snapshot.
    const second = await importResults(id, adminCookie, {
      format: "jsonl",
      content: [
        '{"query":"running shoes","product_id":"p11","title":"Reusable Thing","rank":1}',
      ].join("\n"),
    });
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({ pairs_created: 1 });

    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, id));
    expect(snapshots).toHaveLength(1);

    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, id));
    expect(roundPairs).toHaveLength(2);
    for (const pair of roundPairs) {
      expect(pair.snapshotId).toBe(snapshots[0].id);
    }
  });
});

describe("round start", () => {
  it("refuses to start a round with no pairs (409 no_pairs)", async () => {
    const created = await createRound(adminCookie, { name: "Empty Round" });
    const id = ((await created.json()) as { round: { id: string } }).round.id;
    const res = await startRound(id, adminCookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "no_pairs" });
  });

  it("transitions a draft round with pairs to rating", async () => {
    const db = createDb(env as Env);
    const roundRows = await db
      .select({ id: evalRounds.id })
      .from(evalRounds)
      .where(and(eq(evalRounds.projectId, projectId), eq(evalRounds.name, "Import Round")));
    const id = roundRows[0].id;

    const res = await startRound(id, adminCookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { round: { status: string } };
    expect(body.round.status).toBe("rating");
  });

  it("returns 409 when importing into a non-draft round", async () => {
    const db = createDb(env as Env);
    const roundRows = await db
      .select({ id: evalRounds.id })
      .from(evalRounds)
      .where(and(eq(evalRounds.projectId, projectId), eq(evalRounds.name, "Import Round")));
    const id = roundRows[0].id;

    const res = await importResults(id, adminCookie, {
      format: "csv",
      content: RESULTS_CSV,
    });
    expect(res.status).toBe(409);
  });

  it("returns 409 when starting a round that is already rating", async () => {
    const db = createDb(env as Env);
    const roundRows = await db
      .select({ id: evalRounds.id })
      .from(evalRounds)
      .where(and(eq(evalRounds.projectId, projectId), eq(evalRounds.name, "Import Round")));
    const res = await startRound(roundRows[0].id, adminCookie);
    expect(res.status).toBe(409);
  });

  it("reflects pair counts in the round list after import", async () => {
    const res = await fetchProjectRounds("", { cookie: adminCookie });
    const body = (await res.json()) as {
      rounds: Array<{ name: string; status: string; pairCounts: Record<string, number> }>;
    };
    const importRound = body.rounds.find((r) => r.name === "Import Round")!;
    expect(importRound.status).toBe("rating");
    expect(importRound.pairCounts).toEqual({
      pending: 3,
      rating: 0,
      arbitration: 0,
      invalidated: 0,
      finalized: 0,
    });
  });

  it("leaves no orphan rows: every pair references a stored query", async () => {
    const db = createDb(env as Env);
    const allPairs = await db.select().from(pairs);
    const allQueries = await db.select({ id: queries.id }).from(queries);
    const queryIds = new Set(allQueries.map((q) => q.id));
    for (const pair of allPairs) {
      expect(queryIds.has(pair.queryId)).toBe(true);
    }
    // project row untouched / still exists
    const rows = await db.select().from(projects).where(eq(projects.id, projectId));
    expect(rows).toHaveLength(1);
  });
});

describe("round progress", () => {
  it("counts pairs by status including invalidated and reports reuse breakdown", async () => {
    const created = await createRound(adminCookie, { name: "Progress Round" });
    const roundId = ((await created.json()) as { round: { id: string } }).round.id;

    const db = createDb(env as Env);
    const queryRows = await db
      .select({ id: queries.id })
      .from(queries)
      .where(eq(queries.projectId, projectId));
    const queryId = queryRows[0].id;

    // Seed four pairs covering every status/reuse combination.
    const states: Array<{
      productId: string;
      status: (typeof pairs.status.enumValues)[number];
      reuseFlag: number;
    }> = [
      { productId: "prog-reused", status: "finalized", reuseFlag: 1 },
      { productId: "prog-fresh", status: "finalized", reuseFlag: 0 },
      { productId: "prog-invalidated", status: "invalidated", reuseFlag: 0 },
      { productId: "prog-pending", status: "pending", reuseFlag: 0 },
    ];

    for (const s of states) {
      const snapshotId = crypto.randomUUID();
      await db.insert(productSnapshots).values({
        id: snapshotId,
        projectId,
        productId: s.productId,
        title: `Product ${s.productId}`,
        fingerprint: `fp-${s.productId}`,
        roundId,
      });
      await db.insert(pairs).values({
        id: crypto.randomUUID(),
        roundId,
        queryId,
        productId: s.productId,
        snapshotId,
        rank: 1,
        status: s.status,
        reuseFlag: s.reuseFlag,
      });
    }

    const res = await SELF.fetch(`${BASE}/api/rounds/${roundId}/progress`, {
      headers: { cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "draft",
      project_id: projectId,
      total: 4,
      pending: 1,
      rating: 0,
      arbitration: 0,
      invalidated: 1,
      finalized: 2,
      percent: 50,
      reuse: {
        reused: 1,
        fresh_judged: 1,
        invalidated_pending: 1,
      },
      fetch: null,
      llm: null,
    });
  });

  it("reports zero reuse stats for an empty round", async () => {
    const created = await createRound(adminCookie, { name: "Empty Progress Round" });
    const roundId = ((await created.json()) as { round: { id: string } }).round.id;

    const res = await SELF.fetch(`${BASE}/api/rounds/${roundId}/progress`, {
      headers: { cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "draft",
      project_id: projectId,
      total: 0,
      pending: 0,
      rating: 0,
      arbitration: 0,
      invalidated: 0,
      finalized: 0,
      percent: 0,
      reuse: {
        reused: 0,
        fresh_judged: 0,
        invalidated_pending: 0,
      },
      fetch: null,
      llm: null,
    });
  });
});

describe("reuse detection on results import", () => {
  // Full two-round lifecycle (M3): R1 is finalized → gold labels with
  // fingerprints; R2's import classifies each pair (reuse / invalidate /
  // fresh) via detectReuse; start is gated on the invalidation queue.
  let reuseRound2Id = "";

  it("classifies imported pairs against active gold labels and reports counts", async () => {
    // --- Round 1: import two products, finalize both → active gold labels. ---
    const r1 = await createRound(adminCookie, { name: "Reuse Round 1" });
    const r1Id = ((await r1.json()) as { round: { id: string } }).round.id;

    const r1Import = await importResults(r1Id, adminCookie, {
      format: "csv",
      content: `query,product_id,title,category,image_url,price,rank,attrs
coffee maker,ru-same,Stable Product,kitchen,http://img/stable.jpg,¥100,1,
coffee maker,ru-changed,Old Title,kitchen,http://img/changed.jpg,¥200,2,
`,
    });
    expect(r1Import.status).toBe(201);
    // No gold labels exist yet: both pairs are fresh, and the reuse object
    // is always present in the response even when nothing was classified.
    expect(await r1Import.json()).toMatchObject({
      pairs_created: 2,
      reuse: { reused: 0, invalidated: 0, fresh: 2 },
    });

    const db = createDb(env as Env);
    const r1Pairs = await db.select().from(pairs).where(eq(pairs.roundId, r1Id));
    expect(r1Pairs).toHaveLength(2);
    for (const pair of r1Pairs) {
      await finalizePair(db, pair.id, pair.productId === "ru-same" ? 3 : 2, "human");
    }

    // --- Round 2: one unchanged product, one with a new title, one new. ---
    const r2 = await createRound(adminCookie, { name: "Reuse Round 2" });
    reuseRound2Id = ((await r2.json()) as { round: { id: string } }).round.id;

    const r2Import = await importResults(reuseRound2Id, adminCookie, {
      format: "csv",
      content: `query,product_id,title,category,image_url,price,rank,attrs
coffee maker,ru-same,Stable Product,kitchen,http://img/stable.jpg,¥100,1,
coffee maker,ru-changed,New Title,kitchen,http://img/changed.jpg,¥200,2,
coffee maker,ru-new,Brand New,kitchen,http://img/new.jpg,¥300,3,
no such query,p-x,Ghost,misc,http://img/x.jpg,¥1,1,
coffee maker,ru-invalid,,kitchen,http://img/i.jpg,¥1,1,
`,
    });
    expect(r2Import.status).toBe(201);
    const body = (await r2Import.json()) as {
      pairs_created: number;
      queries_unmatched: number;
      unmatched_samples: string[];
      invalid_rows: number;
      invalid_samples: Array<Record<string, string>>;
      reuse: { reused: number; invalidated: number; fresh: number };
    };
    expect(body.pairs_created).toBe(3);
    expect(body.queries_unmatched).toBe(1);
    expect(body.unmatched_samples).toEqual(["no such query"]);
    expect(body.invalid_rows).toBe(1);
    expect(body.invalid_samples).toHaveLength(1);
    expect(body.reuse).toEqual({ reused: 1, invalidated: 1, fresh: 1 });

    const r2Pairs = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, reuseRound2Id));
    const byProduct = new Map(r2Pairs.map((p) => [p.productId, p]));

    // Unchanged fingerprint → reused: finalized in place with a 'reused'
    // judgment citing the active label's version.
    const same = byProduct.get("ru-same")!;
    expect(same).toMatchObject({ status: "finalized", reuseFlag: 1 });
    const sameJudgments = await db
      .select()
      .from(judgments)
      .where(eq(judgments.pairId, same.id));
    expect(sameJudgments).toHaveLength(1);
    expect(sameJudgments[0]).toMatchObject({
      source: "reused",
      grade: 3,
      reason: "复用自第 1 版标签",
    });

    // Changed fingerprint → invalidated: parked with the label's grade and
    // fingerprint staged for the review queue.
    const r1ChangedSnapshot = await db
      .select()
      .from(productSnapshots)
      .where(
        and(
          eq(productSnapshots.roundId, r1Id),
          eq(productSnapshots.productId, "ru-changed"),
        ),
      );
    const changed = byProduct.get("ru-changed")!;
    expect(changed).toMatchObject({
      status: "invalidated",
      reuseFlag: 0,
      prevGrade: 2,
      prevFingerprint: r1ChangedSnapshot[0].fingerprint,
    });

    // No active label → fresh: left pending for normal judging.
    expect(byProduct.get("ru-new")!).toMatchObject({
      status: "pending",
      reuseFlag: 0,
      prevGrade: null,
      prevFingerprint: null,
    });
  });

  it("blocks start with unresolved invalidations until the queue is cleared", async () => {
    const blocked = await startRound(reuseRound2Id, adminCookie);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({
      error: "unresolved_invalidations",
      count: 1,
    });

    // Simulate the review queue's rejudge action (Task 4's API): the
    // invalidated pair returns to pending with its staging cleared.
    const db = createDb(env as Env);
    await db
      .update(pairs)
      .set({ status: "pending", prevGrade: null, prevFingerprint: null })
      .where(
        and(eq(pairs.roundId, reuseRound2Id), eq(pairs.status, "invalidated")),
      );

    const started = await startRound(reuseRound2Id, adminCookie);
    expect(started.status).toBe(200);
    const body = (await started.json()) as { round: { status: string } };
    expect(body.round.status).toBe("rating");
  });
});

describe("round start with every pair already reused", () => {
  async function queryForProject(): Promise<string> {
    const db = createDb(env as Env);
    const rows = await db
      .select({ id: queries.id })
      .from(queries)
      .where(eq(queries.projectId, projectId));
    return rows[0].id;
  }

  it("starts directly into done when import automatically reuses every pair", async () => {
    const created = await createRound(adminCookie, { name: "Fully Auto Reused Round" });
    const roundId = ((await created.json()) as { round: { id: string } }).round.id;
    const productId = "fully-auto-reused";
    const fingerprint = await productFingerprint(
      ["title", "category", "image_url", "price"],
      { title: "Unchanged Product", category: "kitchen", image_url: "", price: "" },
    );
    const db = createDb(env as Env);
    await db.insert(goldLabels).values({
      id: crypto.randomUUID(),
      projectId,
      queryId: await queryForProject(),
      productId,
      grade: 3,
      fingerprint,
      version: 1,
      source: "human",
      active: 1,
    });

    const imported = await importResults(roundId, adminCookie, {
      format: "jsonl",
      content: JSON.stringify({
        query: "coffee maker",
        product_id: productId,
        title: "Unchanged Product",
        category: "kitchen",
        rank: 1,
      }),
    });
    expect(imported.status).toBe(201);
    expect(await imported.json()).toMatchObject({
      reuse: { reused: 1, invalidated: 0, fresh: 0 },
    });

    const started = await startRound(roundId, adminCookie);
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ round: { status: "done" } });
    const stored = await db.select().from(evalRounds).where(eq(evalRounds.id, roundId));
    expect(stored[0].status).toBe("done");
  });

  it("starts directly into done when every invalidated pair is exempted for reuse", async () => {
    const created = await createRound(adminCookie, { name: "Fully Exempt Reused Round" });
    const roundId = ((await created.json()) as { round: { id: string } }).round.id;
    const productId = "fully-exempt-reused";
    const db = createDb(env as Env);
    await db.insert(goldLabels).values({
      id: crypto.randomUUID(),
      projectId,
      queryId: await queryForProject(),
      productId,
      grade: 2,
      fingerprint: "fp-before-exemption",
      version: 1,
      source: "human",
      active: 1,
    });

    const imported = await importResults(roundId, adminCookie, {
      format: "jsonl",
      content: JSON.stringify({
        query: "coffee maker",
        product_id: productId,
        title: "Changed But Exempt",
        category: "kitchen",
        rank: 1,
      }),
    });
    expect(imported.status).toBe(201);
    expect(await imported.json()).toMatchObject({
      reuse: { reused: 0, invalidated: 1, fresh: 0 },
    });
    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    expect(roundPairs).toHaveLength(1);

    const resolved = await fetchRound(`/${roundId}/invalidations/resolve`, {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        pair_ids: [roundPairs[0].id],
        action: "reuse",
        reason: "商品实质未变",
      }),
    });
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toEqual({ resolved: 1, skipped: 0 });

    const started = await startRound(roundId, adminCookie);
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ round: { status: "done" } });
    const stored = await db.select().from(evalRounds).where(eq(evalRounds.id, roundId));
    expect(stored[0].status).toBe("done");
  });
});

// ---------------------------------------------------------------------------
// M6: search-source round creation, collecting guards, fetch progress
// ---------------------------------------------------------------------------

const SEARCH_SOURCE_TPL = {
  method: "GET",
  path: "/search",
  headers: {},
  query_params: { q: "{{query}}", size: "{{size}}" },
};
const SEARCH_SOURCE_MAP = {
  items: "$.items",
  fields: { product_id: "$.id", title: "$.title", category: "$.category" },
};

async function makeSearchSource(pid: string): Promise<string> {
  const db = createDb(env as Env);
  const id = crypto.randomUUID();
  await db.insert(searchSources).values({
    id,
    projectId: pid,
    name: "test-source",
    type: "generic",
    endpoint: "https://search.example.com",
    authConfig: JSON.stringify({ type: "none", name: "", value: "" }),
    requestTpl: JSON.stringify(SEARCH_SOURCE_TPL),
    responseMap: JSON.stringify(SEARCH_SOURCE_MAP),
  });
  return id;
}

async function waitFor(
  cond: () => Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("waitFor timed out");
}

describe("search-source rounds (M6)", () => {
  afterEach(() => {
    setConsumerFetchImpl(null);
  });

  it("creates a collecting round with per-query fetch jobs and processes them end-to-end via the queue", async () => {
    const sourceId = await makeSearchSource(projectId);
    // The real queue binding dispatches to the real consumer; only the
    // network is stubbed (same seam the search-sources test endpoint uses).
    setConsumerFetchImpl(async () =>
      new Response(
        JSON.stringify({
          items: [
            { id: "sq1", title: "Fetched One", category: "kitchen" },
            { id: "sq2", title: "Fetched Two", category: "kitchen" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await createRound(adminCookie, {
      name: "Search Round",
      search_source_id: sourceId,
      top_n: 5,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { round: { id: string; status: string } };
    expect(body.round.status).toBe("collecting");
    const roundId = body.round.id;

    const db = createDb(env as Env);
    // Wait until the queue consumer resolved every job and released the
    // round from collecting to draft.
    await waitFor(async () => {
      const rows = await db
        .select({ status: evalRounds.status })
        .from(evalRounds)
        .where(eq(evalRounds.id, roundId));
      return rows[0]?.status === "draft";
    });

    // One fetch job per library query (coffee maker / running shoes /
    // yoga mat), all delivered and succeeded.
    const jobs = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.roundId, roundId));
    expect(jobs).toHaveLength(3);
    for (const job of jobs) {
      expect(job).toMatchObject({ status: "success", attempts: 1, error: null });
    }

    // 3 queries × 2 products, same products for every query → 2 shared
    // snapshots, 6 pairs (same persistence path as import-results).
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, roundId));
    expect(snapshots).toHaveLength(2);
    const roundPairs = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, roundId));
    expect(roundPairs).toHaveLength(6);

    const progress = await fetchRound(`/${roundId}/progress`, {
      cookie: adminCookie,
    });
    const pbody = (await progress.json()) as Record<string, unknown>;
    expect(pbody.status).toBe("draft");
    expect(pbody.fetch).toEqual({ total: 3, pending: 0, success: 3, failed: 0 });
  });

  it("creates a draft round without a source exactly as before (no fetch jobs, fetch: null)", async () => {
    const res = await createRound(adminCookie, { name: "Plain Round" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { round: { id: string; status: string } };
    expect(body.round.status).toBe("draft");

    const db = createDb(env as Env);
    const jobs = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.roundId, body.round.id));
    expect(jobs).toHaveLength(0);

    const progress = await fetchRound(`/${body.round.id}/progress`, {
      cookie: adminCookie,
    });
    expect(((await progress.json()) as { fetch: unknown }).fetch).toBeNull();
  });

  it("404s when the source is missing or belongs to another project", async () => {
    const missing = await createRound(adminCookie, {
      name: "Bad Source",
      search_source_id: crypto.randomUUID(),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });

    // Source of a different project in the same tenant is still a 404.
    const other = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "other-project" }),
    });
    const otherProjectId = ((await other.json()) as { id: string }).id;
    const foreignSourceId = await makeSearchSource(otherProjectId);
    const foreign = await createRound(adminCookie, {
      name: "Foreign Source",
      search_source_id: foreignSourceId,
    });
    expect(foreign.status).toBe(404);
  });

  it("rejects a search-source round when the project has no queries (409 no_queries)", async () => {
    // A source on a project with an empty query library would create zero
    // jobs and zero messages, leaving the round collecting forever.
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "queryless-project" }),
    });
    expect(created.status).toBe(201);
    const emptyProjectId = ((await created.json()) as { id: string }).id;
    const sourceId = await makeSearchSource(emptyProjectId);

    const db = createDb(env as Env);
    const jobsBefore = await db.select({ id: fetchJobs.id }).from(fetchJobs);

    const res = await SELF.fetch(`${BASE}/api/projects/${emptyProjectId}/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "No Queries", search_source_id: sourceId }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "no_queries" });

    // Nothing was persisted: no round row and no fetch jobs (queue messages
    // are only sent after job rows exist, so none were dispatched either).
    const rounds = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.projectId, emptyProjectId));
    expect(rounds).toHaveLength(0);
    const jobsAfter = await db.select({ id: fetchJobs.id }).from(fetchJobs);
    expect(jobsAfter).toHaveLength(jobsBefore.length);
  });

  it("validates top_n (1-100)", async () => {
    const sourceId = await makeSearchSource(projectId);
    for (const top_n of [0, 101, 1.5, "20"]) {
      const res = await createRound(adminCookie, {
        name: "Bad top_n",
        search_source_id: sourceId,
        top_n,
      });
      expect(res.status).toBe(400);
    }
  });

  it("rejects import-results and start while the round is collecting", async () => {
    // Directly seed a collecting round with one pending job and NO queue
    // message, so it deterministically stays collecting.
    const db = createDb(env as Env);
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "stuck-collecting",
      status: "collecting",
      searchSourceId: await makeSearchSource(projectId),
    });
    const queryRows = await db
      .select({ id: queries.id })
      .from(queries)
      .where(eq(queries.projectId, projectId))
      .limit(1);
    await db.insert(fetchJobs).values({
      id: crypto.randomUUID(),
      roundId,
      queryId: queryRows[0].id,
    });

    const imported = await importResults(roundId, adminCookie, {
      format: "csv",
      content: RESULTS_CSV,
    });
    expect(imported.status).toBe(409);
    expect(await imported.json()).toEqual({ error: "round_collecting" });

    const started = await startRound(roundId, adminCookie);
    expect(started.status).toBe(409);
    expect(await started.json()).toEqual({ error: "round_collecting" });

    const progress = await fetchRound(`/${roundId}/progress`, {
      cookie: adminCookie,
    });
    const pbody = (await progress.json()) as Record<string, unknown>;
    expect(pbody.status).toBe("collecting");
    expect(pbody.fetch).toEqual({ total: 1, pending: 1, success: 0, failed: 0 });
  });
});

describe("query-set rounds (Task 7)", () => {
  let setProjectId = "";
  let setId = "";
  let setName = "";
  let memberQueryIds: string[] = [];
  let adminUserId = "";

  afterEach(() => {
    setConsumerFetchImpl(null);
  });

  function createRoundIn(
    pid: string,
    cookie: string,
    body: unknown,
  ): Promise<Response> {
    return SELF.fetch(`${BASE}/api/projects/${pid}/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  /** A queue binding that records messages instead of dispatching them:
   *  keeps the big-fixture tests deterministic (no background consumer
   *  storm) while still exercising the handler's full dispatch logic.
   *  `calls` additionally records each sendBatch invocation's message
   *  count so tests can pin the ≤100-messages-per-call chunking. */
  function makeRecordingQueue(
    sent: Array<{ round_id: string; query_id: string }>,
    calls?: number[],
  ) {
    return {
      send: async () => {},
      sendBatch: async (
        messages: Array<{ body: { round_id: string; query_id: string } }>,
      ) => {
        calls?.push(messages.length);
        sent.push(...messages.map((m) => m.body));
      },
    } as unknown as Env["SEARCH_FETCH"];
  }

  beforeAll(async () => {
    const db = createDb(env as Env);
    const adminRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    adminUserId = adminRows[0].id;

    // A project with a 6-query library (the main projectId library is pinned
    // at 3 queries by the M6 tests above, so it cannot host a 5-member set).
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "query-set-rounds" }),
    });
    expect(created.status).toBe(201);
    setProjectId = ((await created.json()) as { id: string }).id;

    const imported = await SELF.fetch(
      `${BASE}/api/projects/${setProjectId}/queries/import`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          format: "csv",
          content: "text\nset-q1\nset-q2\nset-q3\nset-q4\nset-q5\nset-q6\n",
        }),
      },
    );
    expect(imported.status).toBe(201);

    // A 5-member set drawn through the real sampling API.
    const setRes = await SELF.fetch(
      `${BASE}/api/projects/${setProjectId}/query-sets`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          name: "Five Member Set",
          spec: { method: "random", size: 5, seed: 7 },
        }),
      },
    );
    expect(setRes.status).toBe(201);
    const setBody = (await setRes.json()) as {
      set: { id: string; name: string };
    };
    setId = setBody.set.id;
    setName = setBody.set.name;

    const members = await db
      .select({ queryId: querySetMembers.queryId })
      .from(querySetMembers)
      .where(eq(querySetMembers.querySetId, setId));
    memberQueryIds = members.map((m) => m.queryId);
    expect(memberQueryIds).toHaveLength(5);
  });

  it("(a) draws fetch jobs from the set's members and exposes query_set to management", async () => {
    const sourceId = await makeSearchSource(setProjectId);
    setConsumerFetchImpl(
      async () =>
        new Response(
          JSON.stringify({
            items: [{ id: "sq1", title: "Fetched One", category: "kitchen" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    const res = await createRoundIn(setProjectId, adminCookie, {
      name: "Set Round",
      search_source_id: sourceId,
      query_set_id: setId,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      round: { id: string; status: string; query_set: unknown };
    };
    expect(body.round.status).toBe("collecting");
    expect(body.round.query_set).toEqual({ id: setId, name: setName });
    const roundId = body.round.id;

    const db = createDb(env as Env);
    const roundRows = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId));
    expect(roundRows[0].querySetId).toBe(setId);

    // fetch_jobs cover exactly the set members — not the 6-query library.
    const jobs = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.roundId, roundId));
    expect(jobs).toHaveLength(5);
    expect(new Set(jobs.map((j) => j.queryId))).toEqual(
      new Set(memberQueryIds),
    );

    // The full M6 pipeline still runs off a set-sourced job list.
    await waitFor(async () => {
      const rows = await db
        .select({ status: evalRounds.status })
        .from(evalRounds)
        .where(eq(evalRounds.id, roundId));
      return rows[0]?.status === "draft";
    });
    const roundPairs = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, roundId));
    expect(roundPairs).toHaveLength(5);

    // Management list and start responses carry the set reference too.
    const list = await SELF.fetch(
      `${BASE}/api/projects/${setProjectId}/rounds`,
      { headers: { cookie: adminCookie } },
    );
    const listBody = (await list.json()) as {
      rounds: Array<{ id: string; query_set: unknown }>;
    };
    expect(listBody.rounds.find((r) => r.id === roundId)?.query_set).toEqual({
      id: setId,
      name: setName,
    });

    const started = await startRound(roundId, adminCookie);
    expect(started.status).toBe(200);
    expect(
      ((await started.json()) as { round: { query_set: unknown } }).round
        .query_set,
    ).toEqual({ id: setId, name: setName });
  });

  it("(b) 404s for an unknown set id or a set owned by another project", async () => {
    const sourceId = await makeSearchSource(setProjectId);

    const missing = await createRoundIn(setProjectId, adminCookie, {
      name: "No Such Set",
      search_source_id: sourceId,
      query_set_id: crypto.randomUUID(),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });

    // A set of a different project in the same tenant is still a 404.
    const otherSet = await SELF.fetch(
      `${BASE}/api/projects/${projectId}/query-sets`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          name: "Other Project Set",
          spec: { method: "random", size: 2, seed: 3 },
        }),
      },
    );
    expect(otherSet.status).toBe(201);
    const otherSetId = ((await otherSet.json()) as { set: { id: string } }).set
      .id;

    const foreign = await createRoundIn(setProjectId, adminCookie, {
      name: "Foreign Set",
      search_source_id: sourceId,
      query_set_id: otherSetId,
    });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: "not_found" });
  });

  it("(c) 409s empty_set for a 0-member set without persisting anything", async () => {
    // An all-zero quota stratified draw is the one API path that persists a
    // valid set with zero members.
    const zero = await SELF.fetch(
      `${BASE}/api/projects/${setProjectId}/query-sets`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          name: "Zero Member Set",
          spec: {
            method: "stratified",
            seed: 1,
            strata: { mode: "auto_quantile", quota: {} },
          },
        }),
      },
    );
    expect(zero.status).toBe(201);
    const zeroSetId = ((await zero.json()) as { set: { id: string } }).set.id;

    const db = createDb(env as Env);
    const members = await db
      .select()
      .from(querySetMembers)
      .where(eq(querySetMembers.querySetId, zeroSetId));
    expect(members).toHaveLength(0);

    const sourceId = await makeSearchSource(setProjectId);
    const jobsBefore = await db.select({ id: fetchJobs.id }).from(fetchJobs);
    const res = await createRoundIn(setProjectId, adminCookie, {
      name: "Empty Set Round",
      search_source_id: sourceId,
      query_set_id: zeroSetId,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "empty_set" });

    // Rejected before any round/job row (and therefore any queue message).
    const rounds = await db
      .select()
      .from(evalRounds)
      .where(
        and(
          eq(evalRounds.projectId, setProjectId),
          eq(evalRounds.name, "Empty Set Round"),
        ),
      );
    expect(rounds).toHaveLength(0);
    const jobsAfter = await db.select({ id: fetchJobs.id }).from(fetchJobs);
    expect(jobsAfter).toHaveLength(jobsBefore.length);
  });

  it("(d) caps set-based rounds at 2000 queries in demo mode only", async () => {
    // 2001-member fixture via direct chunked inserts (per the task ruling —
    // drawing it through the sampling API would need a 2001-query library).
    const db = createDb(env as Env);
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "demo-cap-project" }),
    });
    const capProjectId = ((await created.json()) as { id: string }).id;
    const capSourceId = await makeSearchSource(capProjectId);

    const queryIds: string[] = [];
    for (let i = 0; i < 2001; i++) queryIds.push(crypto.randomUUID());
    for (let i = 0; i < queryIds.length; i += 20) {
      await db.insert(queries).values(
        queryIds.slice(i, i + 20).map((id, j) => ({
          id,
          projectId: capProjectId,
          text: `cap-query-${i + j}`,
          hash: `cap-hash-${i + j}`,
        })),
      );
    }
    const capSetId = crypto.randomUUID();
    await db.insert(querySets).values({
      id: capSetId,
      projectId: capProjectId,
      name: "Cap Set",
      method: "random",
      spec: "{}",
      createdBy: adminUserId,
    });
    for (let i = 0; i < queryIds.length; i += 20) {
      await db.insert(querySetMembers).values(
        queryIds.slice(i, i + 20).map((queryId) => ({
          querySetId: capSetId,
          queryId,
          inclusionProb: 1,
        })),
      );
    }

    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "Cap Round",
        search_source_id: capSourceId,
        query_set_id: capSetId,
      }),
    };

    // Demo deployment: hard reject before anything is persisted.
    const demoRes = await app.request(
      `${BASE}/api/projects/${capProjectId}/rounds`,
      init,
      { ...env, DEMO_MODE: "true" } as Env,
    );
    expect(demoRes.status).toBe(409);
    expect(await demoRes.json()).toEqual({ error: "demo_round_too_large" });
    const capRounds = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.projectId, capProjectId));
    expect(capRounds).toHaveLength(0);

    // Identical request on a normal deployment: 201. The queue binding is
    // stubbed so the test stays deterministic (2001 messages would otherwise
    // dispatch to the real consumer in the background); the stub also pins
    // the dispatch order — member query id ascending.
    const sent: Array<{ round_id: string; query_id: string }> = [];
    const calls: number[] = [];
    const okRes = await app.request(
      `${BASE}/api/projects/${capProjectId}/rounds`,
      init,
      { ...env, SEARCH_FETCH: makeRecordingQueue(sent, calls) } as Env,
    );
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as {
      round: { id: string; query_set: unknown };
    };
    expect(okBody.round.query_set).toEqual({ id: capSetId, name: "Cap Set" });

    const jobs = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.roundId, okBody.round.id));
    expect(jobs).toHaveLength(2001);
    expect(new Set(jobs.map((j) => j.queryId))).toEqual(new Set(queryIds));
    expect(sent.map((m) => m.query_id)).toEqual([...queryIds].sort());
    for (const m of sent) expect(m.round_id).toBe(okBody.round.id);
    // 2001 messages leave as 21 sendBatch calls, each within the
    // 100-message Cloudflare Queues cap.
    expect(calls).toEqual([...Array(20).fill(100), 1]);
  }, 60_000);

  it("(e) keeps the legacy full-library behavior when query_set_id is absent", async () => {
    const sourceId = await makeSearchSource(projectId);
    const sent: Array<{ round_id: string; query_id: string }> = [];
    const res = await app.request(
      `${BASE}/api/projects/${projectId}/rounds`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          name: "Legacy Full Library",
          search_source_id: sourceId,
        }),
      },
      { ...env, SEARCH_FETCH: makeRecordingQueue(sent) } as Env,
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      round: { id: string; status: string; query_set: unknown };
    };
    expect(body.round.status).toBe("collecting");
    expect(body.round.query_set).toBeNull();

    const db = createDb(env as Env);
    const roundRows = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, body.round.id));
    expect(roundRows[0].querySetId).toBeNull();

    // fetch_jobs still cover the whole 3-query library.
    const library = await db
      .select({ id: queries.id })
      .from(queries)
      .where(eq(queries.projectId, projectId));
    expect(library).toHaveLength(3);
    const jobs = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.roundId, body.round.id));
    expect(jobs).toHaveLength(3);
    expect(new Set(jobs.map((j) => j.queryId))).toEqual(
      new Set(library.map((q) => q.id)),
    );
    expect(sent).toHaveLength(3);

    // The management list exposes query_set: null for set-less rounds.
    const list = await SELF.fetch(`${BASE}/api/projects/${projectId}/rounds`, {
      headers: { cookie: adminCookie },
    });
    const listBody = (await list.json()) as {
      rounds: Array<{ id: string; query_set: unknown }>;
    };
    expect(
      listBody.rounds.find((r) => r.id === body.round.id)?.query_set,
    ).toBeNull();
  });

  it("(f) never exposes query_set (or judging) to raters", async () => {
    // setProjectId holds the (a) round, which DOES reference a set — the
    // rater view must still not carry the key (double-blind contract).
    const res = await SELF.fetch(`${BASE}/api/projects/${setProjectId}/rounds`, {
      headers: { cookie: raterCookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rounds: Array<Record<string, unknown>>;
    };
    expect(body.rounds.length).toBeGreaterThan(0);
    for (const round of body.rounds) {
      expect(round).not.toHaveProperty("query_set");
      expect(round).not.toHaveProperty("judging");
    }
  });

  it("(g) chunks a >100-member creation dispatch into ≤100-message sendBatch calls, order preserved", async () => {
    // A 250-member set just over two queue chunks; direct inserts keep the
    // fixture cheap (same ruling as the 2001-member cap fixture above).
    const db = createDb(env as Env);
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "chunked-dispatch-project" }),
    });
    const chunkProjectId = ((await created.json()) as { id: string }).id;
    const chunkSourceId = await makeSearchSource(chunkProjectId);

    const queryIds: string[] = [];
    for (let i = 0; i < 250; i++) queryIds.push(crypto.randomUUID());
    for (let i = 0; i < queryIds.length; i += 20) {
      await db.insert(queries).values(
        queryIds.slice(i, i + 20).map((id, j) => ({
          id,
          projectId: chunkProjectId,
          text: `chunk-query-${i + j}`,
          hash: `chunk-hash-${i + j}`,
        })),
      );
    }
    const chunkSetId = crypto.randomUUID();
    await db.insert(querySets).values({
      id: chunkSetId,
      projectId: chunkProjectId,
      name: "Chunk Set",
      method: "random",
      spec: "{}",
      createdBy: adminUserId,
    });
    for (let i = 0; i < queryIds.length; i += 20) {
      await db.insert(querySetMembers).values(
        queryIds.slice(i, i + 20).map((queryId) => ({
          querySetId: chunkSetId,
          queryId,
          inclusionProb: 1,
        })),
      );
    }

    const sent: Array<{ round_id: string; query_id: string }> = [];
    const calls: number[] = [];
    const res = await app.request(
      `${BASE}/api/projects/${chunkProjectId}/rounds`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          name: "Chunked Round",
          search_source_id: chunkSourceId,
          query_set_id: chunkSetId,
        }),
      },
      { ...env, SEARCH_FETCH: makeRecordingQueue(sent, calls) } as Env,
    );
    expect(res.status).toBe(201);
    const roundId = ((await res.json()) as { round: { id: string } }).round.id;

    // 250 messages leave as three sendBatch calls, each within the
    // 100-message Cloudflare Queues cap, total order preserved (member
    // query id ascending).
    expect(calls).toEqual([100, 100, 50]);
    expect(sent.map((m) => m.query_id)).toEqual([...queryIds].sort());
    for (const m of sent) expect(m.round_id).toBe(roundId);
  });
});
