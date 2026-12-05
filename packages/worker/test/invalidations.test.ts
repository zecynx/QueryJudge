/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type Database } from "../src/db/client";
import {
  evalRounds,
  goldLabels,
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
import { finalizePair } from "@queryjudge/core/judging/finalize";
import { productFingerprint, queryHash } from "@queryjudge/core/judging/fingerprint";
import { detectReuse, type ReuseReport } from "@queryjudge/core/judging/reuse";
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

/** The project's default fingerprint fields (schema default). */
const FP_FIELDS = ["title", "category", "image_url", "price"];

interface Spec {
  title: string;
  category: string;
  imageUrl: string;
  price: string;
  attrs: string | null;
}

interface SnapshotPayload {
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: unknown;
}

interface QueueItem {
  pair_id: string;
  query_text: string;
  product_id: string;
  prev_grade: number | null;
  current_snapshot: SnapshotPayload;
  previous_snapshot: SnapshotPayload | null;
  changed_fields: string[];
}

let db: Database;
let tenantId = "";
let projectId = "";
let queryId = "";

let adminCookie = "";
let pmCookie = "";
let rater1Cookie = "";
let rater2Cookie = "";
let otherTenantCookie = "";

let round2Id = ""; // draft: the GET queue round (5 invalidated + 1 fresh)
let round3Id = ""; // draft: rejudge → start → dual-rating flow
let round4Id = ""; // draft: reuse exemption + skipped accounting
let round5Id = ""; // rating: non-draft 409 / GET still readable

const queuePairIds: Record<string, string> = {};
let rejudgePairId = "";
let exempt1PairId = "";
let exempt2PairId = "";
let fresh4PairId = "";
let nondraftPairId = "";

let report2: ReuseReport;
let report3: ReuseReport;
let report4: ReuseReport;

/** Round-1 (historical) product specs; all finalized into gold labels. */
const R1_SPECS: Record<string, Spec> = {
  "p-title": { title: "Old Title", category: "cat-a", imageUrl: "http://img/t", price: "5.00", attrs: '{"note":"round-1"}' },
  "p-price": { title: "Price Product", category: "cat-a", imageUrl: "http://img/p", price: "1.00", attrs: null },
  "p-multi": { title: "Multi Old", category: "cat-a", imageUrl: "http://img/m", price: "3.00", attrs: null },
  "p-rejudge": { title: "Rejudge V1", category: "cat-a", imageUrl: "http://img/r", price: "7.00", attrs: null },
  "p-exempt1": { title: "Exempt One V1", category: "cat-a", imageUrl: "http://img/e1", price: "11.00", attrs: null },
  "p-exempt2": { title: "Exempt Two", category: "cat-a", imageUrl: "http://img/e2", price: "4.00", attrs: null },
};

const R1_GRADES: Record<string, number> = {
  "p-title": 2,
  "p-price": 3,
  "p-multi": 4,
  "p-rejudge": 2,
  "p-exempt1": 3,
  "p-exempt2": 1,
};

/** Round-2 (queue round) snapshots: configured fields change per product. */
const R2_SPECS: Record<string, Spec> = {
  "p-title": { title: "New Title", category: "cat-a", imageUrl: "http://img/t", price: "5.00", attrs: '{"note":"current"}' },
  "p-price": { title: "Price Product", category: "cat-a", imageUrl: "http://img/p", price: "2.00", attrs: null },
  "p-multi": { title: "Multi New", category: "cat-a", imageUrl: "http://img/m", price: "9.99", attrs: null },
  "p-orphan": { title: "Orphan Product", category: "cat-b", imageUrl: "http://img/o", price: "6.00", attrs: null },
  "p-nullfp": { title: "Null Fp Product", category: "cat-b", imageUrl: "http://img/n", price: "8.00", attrs: null },
  "p-fresh": { title: "Fresh Product", category: "cat-c", imageUrl: "http://img/f", price: "1.00", attrs: null },
};

function fpOf(productId: string, spec: Spec): Promise<string> {
  return productFingerprint(FP_FIELDS, {
    title: spec.title,
    category: spec.category,
    image_url: spec.imageUrl,
    price: spec.price,
    attrs: spec.attrs,
    product_id: productId,
  });
}

async function makeSnapshot(
  roundId: string,
  productId: string,
  spec: Spec,
  capturedAt?: Date,
): Promise<string> {
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: spec.title,
    category: spec.category,
    imageUrl: spec.imageUrl,
    price: spec.price,
    attrs: spec.attrs,
    fingerprint: await fpOf(productId, spec),
    roundId,
    ...(capturedAt ? { capturedAt } : {}),
  });
  return snapshotId;
}

async function makePair(
  roundId: string,
  productId: string,
  spec: Spec,
  capturedAt?: Date,
): Promise<string> {
  const snapshotId = await makeSnapshot(roundId, productId, spec, capturedAt);
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId,
    snapshotId,
    rank: 1,
    status: "pending",
  });
  return pairId;
}

async function makeRound(name: string, status: "draft" | "rating" | "done"): Promise<string> {
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({ id: roundId, projectId, name, status });
  return roundId;
}

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<{ cookie: string; userId: string }> {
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
  return { cookie: `re_session=${token}`, userId };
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

function getQueue(roundId: string, cookie?: string): Promise<Response> {
  return fetchRound(`/${roundId}/invalidations`, { cookie });
}

function resolve(roundId: string, cookie: string, body: unknown): Promise<Response> {
  return fetchRound(`/${roundId}/invalidations/resolve`, {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

function claimNext(cookie: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${projectId}/tasks/next`, {
    headers: { cookie },
  });
}

function submit(cookie: string, assignmentId: string, body: unknown): Promise<Response> {
  return SELF.fetch(`${BASE}/api/tasks/${assignmentId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

async function pairOf(pairId: string) {
  const rows = await db.select().from(pairs).where(eq(pairs.id, pairId));
  return rows[0];
}

async function judgmentsOf(pairId: string) {
  return db.select().from(judgments).where(eq(judgments.pairId, pairId));
}

async function labelsFor(productIds: string[]) {
  return db
    .select()
    .from(goldLabels)
    .where(
      and(eq(goldLabels.projectId, projectId), inArray(goldLabels.productId, productIds)),
    );
}

async function insertSnapshotRows(rows: Array<typeof productSnapshots.$inferInsert>) {
  for (let i = 0; i < rows.length; i += 9) {
    await db.insert(productSnapshots).values(rows.slice(i, i + 9));
  }
}

async function insertPairRows(rows: Array<typeof pairs.$inferInsert>) {
  // 8 rows per chunk: drizzle inlines column defaults, so every insert
  // carries all 12 pairs columns — 8 × 12 = 96 stays under D1's
  // 100-bound-variable cap (9 × 12 = 108 would not).
  for (let i = 0; i < rows.length; i += 8) {
    await db.insert(pairs).values(rows.slice(i, i + 8));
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
    body: JSON.stringify({ name: "invalidation-target" }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { id: string }).id;

  queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "shared query",
    hash: queryHash("shared query"),
  });

  pmCookie = (await makeUser("pm@example.com", "project_manager", tenantId)).cookie;
  // M4: claiming tasks requires a qualified rater qualification.
  const r1 = await makeUser("rater1@example.com", "rater", tenantId);
  rater1Cookie = r1.cookie;
  await qualifyRater(db, projectId, r1.userId);
  const r2 = await makeUser("rater2@example.com", "rater", tenantId);
  rater2Cookie = r2.cookie;
  await qualifyRater(db, projectId, r2.userId);
  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = (await makeUser("other@example.com", "tenant_admin", otherTenantId)).cookie;

  // --- Historical rounds: p-title has TWO same-fingerprint snapshots in
  // different rounds (round-0 older, round-1 newer; attrs differ but is not
  // a fingerprint field) so the queue's previous-snapshot lookup must pick
  // the latest captured_at. ---
  const round0Id = await makeRound("round-0", "done");
  await makeSnapshot(
    round0Id,
    "p-title",
    { ...R1_SPECS["p-title"], attrs: '{"note":"round-0"}' },
    new Date("2024-01-01T00:00:00Z"),
  );

  const round1Id = await makeRound("round-1", "done");
  for (const [productId, grade] of Object.entries(R1_GRADES)) {
    const pairId = await makePair(
      round1Id,
      productId,
      R1_SPECS[productId],
      productId === "p-title" ? new Date("2024-06-01T00:00:00Z") : undefined,
    );
    await finalizePair(db, pairId, grade, "human");
  }

  // Pre-M3 label (null fingerprint) and an orphan-fingerprint label whose
  // fingerprint matches no snapshot anywhere.
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId,
    queryId,
    productId: "p-nullfp",
    grade: 2,
    fingerprint: null,
    version: 1,
    source: "human",
    active: 1,
    updatedAt: new Date(),
  });
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId,
    queryId,
    productId: "p-orphan",
    grade: 3,
    fingerprint: "fp-orphan-no-such-snapshot",
    version: 1,
    source: "human",
    active: 1,
    updatedAt: new Date(),
  });

  // --- Round 2 (draft): the GET queue fixture. ---
  round2Id = await makeRound("round-2-queue", "draft");
  for (const productId of ["p-title", "p-price", "p-multi", "p-orphan", "p-nullfp"]) {
    queuePairIds[productId] = await makePair(round2Id, productId, R2_SPECS[productId]);
  }
  queuePairIds["p-fresh"] = await makePair(round2Id, "p-fresh", R2_SPECS["p-fresh"]);
  report2 = await detectReuse(db, round2Id);

  // --- Round 3 (draft): one invalidated pair for the rejudge flow. ---
  round3Id = await makeRound("round-3-rejudge", "draft");
  rejudgePairId = await makePair(round3Id, "p-rejudge", {
    ...R1_SPECS["p-rejudge"],
    title: "Rejudge V2",
  });
  report3 = await detectReuse(db, round3Id);

  // --- Round 4 (draft): two invalidated pairs for reuse exemption, plus a
  // fresh pending pair used by the skipped accounting. ---
  round4Id = await makeRound("round-4-reuse", "draft");
  exempt1PairId = await makePair(round4Id, "p-exempt1", {
    ...R1_SPECS["p-exempt1"],
    title: "Exempt One V2",
  });
  exempt2PairId = await makePair(round4Id, "p-exempt2", {
    ...R1_SPECS["p-exempt2"],
    price: "4.50",
  });
  fresh4PairId = await makePair(round4Id, "p-fresh4", {
    title: "Fresh Four",
    category: "cat-c",
    imageUrl: "http://img/f4",
    price: "2.00",
    attrs: null,
  });
  report4 = await detectReuse(db, round4Id);

  // --- Round 5 (rating): a pair parked in the queue of a non-draft round. ---
  round5Id = await makeRound("round-5-nondraft", "rating");
  const ndSnapshotId = await makeSnapshot(round5Id, "p-nondraft", {
    title: "ND Product",
    category: "cat-a",
    imageUrl: "http://img/nd",
    price: "1.00",
    attrs: null,
  });
  nondraftPairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: nondraftPairId,
    roundId: round5Id,
    queryId,
    productId: "p-nondraft",
    snapshotId: ndSnapshotId,
    rank: 1,
    status: "invalidated",
    prevGrade: 2,
    prevFingerprint: "fp-nondraft-prev",
  });
});

describe("fixtures", () => {
  it("classified the fixture rounds as expected", () => {
    expect(report2).toEqual({ reused: 0, invalidated: 5, fresh: 1 });
    expect(report3).toEqual({ reused: 0, invalidated: 1, fresh: 0 });
    expect(report4).toEqual({ reused: 0, invalidated: 2, fresh: 1 });
  });
});

describe("invalidation queue auth", () => {
  it("GET returns 401 without a session", async () => {
    const res = await getQueue(round2Id);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("GET returns 403 for a rater", async () => {
    const res = await getQueue(round2Id, rater1Cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("GET returns 404 for another tenant's admin", async () => {
    const res = await getQueue(round2Id, otherTenantCookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("GET returns 404 for an unknown round", async () => {
    const res = await getQueue(crypto.randomUUID(), adminCookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("POST returns 401 without a session", async () => {
    const res = await fetchRound(`/${round2Id}/invalidations/resolve`, {
      method: "POST",
      body: JSON.stringify({ pair_ids: [queuePairIds["p-title"]], action: "rejudge" }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("POST returns 403 for a rater", async () => {
    const res = await resolve(round2Id, rater1Cookie, {
      pair_ids: [queuePairIds["p-title"]],
      action: "rejudge",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("POST returns 404 for another tenant's admin", async () => {
    const res = await resolve(round2Id, otherTenantCookie, {
      pair_ids: [queuePairIds["p-title"]],
      action: "rejudge",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("GET /api/rounds/:id/invalidations", () => {
  it("returns queued pairs with snapshots, changed fields and previous snapshots", async () => {
    const res = await getQueue(round2Id, pmCookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: QueueItem[] };
    expect(body.items).toHaveLength(5);
    const byProduct = new Map(body.items.map((i) => [i.product_id, i]));

    const title = byProduct.get("p-title");
    expect(title).toMatchObject({
      pair_id: queuePairIds["p-title"],
      query_text: "shared query",
      product_id: "p-title",
      prev_grade: 2,
      changed_fields: ["title"],
    });
    expect(title?.current_snapshot).toEqual({
      title: "New Title",
      category: "cat-a",
      image_url: "http://img/t",
      price: "5.00",
      attrs: { note: "current" },
    });
    // Among the same-fingerprint history (round-0 and round-1), the latest
    // captured_at wins: the round-1 snapshot is the previous one.
    expect(title?.previous_snapshot).toEqual({
      title: "Old Title",
      category: "cat-a",
      image_url: "http://img/t",
      price: "5.00",
      attrs: { note: "round-1" },
    });

    const price = byProduct.get("p-price");
    expect(price).toMatchObject({ prev_grade: 3, changed_fields: ["price"] });
    expect(price?.previous_snapshot).toMatchObject({
      title: "Price Product",
      price: "1.00",
    });

    // Multiple changed fields follow the configured fingerprint field order.
    expect(byProduct.get("p-multi")).toMatchObject({
      prev_grade: 4,
      changed_fields: ["title", "price"],
    });

    // Orphan fingerprint (matches no snapshot) and null fingerprint both
    // yield no previous snapshot and no per-field diff.
    expect(byProduct.get("p-orphan")).toMatchObject({
      prev_grade: 3,
      previous_snapshot: null,
      changed_fields: [],
    });
    expect(byProduct.get("p-nullfp")).toMatchObject({
      prev_grade: 2,
      previous_snapshot: null,
      changed_fields: [],
    });

    // Pairs without a gold label never enter the queue.
    expect(byProduct.has("p-fresh")).toBe(false);
  });
});

describe("POST /api/rounds/:id/invalidations/resolve validation", () => {
  it("returns 400 reason_required when reuse has no reason", async () => {
    const res = await resolve(round4Id, adminCookie, {
      pair_ids: [exempt1PairId],
      action: "reuse",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "reason_required" });
    // Nothing was written.
    expect((await pairOf(exempt1PairId)).status).toBe("invalidated");
  });

  it("returns 400 reason_required when the reason is blank", async () => {
    const res = await resolve(round4Id, adminCookie, {
      pair_ids: [exempt1PairId],
      action: "reuse",
      reason: "   ",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "reason_required" });
  });

  it("returns 400 for an unknown action", async () => {
    const res = await resolve(round4Id, adminCookie, {
      pair_ids: [exempt1PairId],
      action: "skip",
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for an empty pair_ids list", async () => {
    const res = await resolve(round4Id, adminCookie, {
      pair_ids: [],
      action: "rejudge",
    });
    expect(res.status).toBe(400);
  });
});

describe("POST resolve: rejudge", () => {
  it("returns pairs to pending and clears the staged columns", async () => {
    const res = await resolve(round3Id, adminCookie, {
      pair_ids: [rejudgePairId],
      action: "rejudge",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ resolved: 1, skipped: 0 });

    const pair = await pairOf(rejudgePairId);
    expect(pair).toMatchObject({
      status: "pending",
      reuseFlag: 0,
      prevGrade: null,
      prevFingerprint: null,
    });
    expect(await judgmentsOf(rejudgePairId)).toHaveLength(0);
  });

  it("lets the rejudged pair start and complete dual rating into a new label version", async () => {
    const start = await fetchRound(`/${round3Id}/start`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(start.status).toBe(200);

    // Both raters claim the same (only eligible) pair.
    const claim1 = (await (await claimNext(rater1Cookie)).json()) as {
      task: { assignment_id: string; pair: { id: string } } | null;
    };
    expect(claim1.task?.pair.id).toBe(rejudgePairId);
    const claim2 = (await (await claimNext(rater2Cookie)).json()) as {
      task: { assignment_id: string; pair: { id: string } } | null;
    };
    expect(claim2.task?.pair.id).toBe(rejudgePairId);

    const first = await submit(rater1Cookie, claim1.task!.assignment_id, { grade: 3 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ result: "recorded" });
    const second = await submit(rater2Cookie, claim2.task!.assignment_id, { grade: 3 });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ result: "agreed" });

    expect((await pairOf(rejudgePairId)).status).toBe("finalized");

    // Re-judging produced a NEW gold label version against the new snapshot.
    const labels = await labelsFor(["p-rejudge"]);
    expect(labels).toHaveLength(2);
    const active = labels.filter((l) => l.active === 1);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      version: 2,
      grade: 3,
      fingerprint: await fpOf("p-rejudge", { ...R1_SPECS["p-rejudge"], title: "Rejudge V2" }),
    });
    const superseded = labels.find((l) => l.active === 0)!;
    expect(superseded.version).toBe(1);
    expect(superseded.supersededBy).toBe(active[0].id);
  });
});

describe("POST resolve: reuse exemption", () => {
  it("finalizes with an exempt-reuse judgment and leaves gold labels untouched", async () => {
    const before = await labelsFor(["p-exempt1", "p-exempt2"]);
    expect(before).toHaveLength(2);

    const reason = "包装文案微调，商品实质不变";
    const res = await resolve(round4Id, pmCookie, {
      pair_ids: [
        exempt1PairId,
        exempt2PairId,
        fresh4PairId, // pending, not in the queue → skipped
        crypto.randomUUID(), // unknown → skipped
        queuePairIds["p-title"], // invalidated but in ANOTHER round → skipped
      ],
      action: "reuse",
      reason,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ resolved: 2, skipped: 3 });

    const p1 = await pairOf(exempt1PairId);
    expect(p1).toMatchObject({ status: "finalized", reuseFlag: 1, prevGrade: 3 });
    // Staging columns are kept as history on exemption.
    expect(p1.prevFingerprint).toBe(await fpOf("p-exempt1", R1_SPECS["p-exempt1"]));
    const j1 = await judgmentsOf(exempt1PairId);
    expect(j1).toHaveLength(1);
    expect(j1[0]).toMatchObject({
      pairId: exempt1PairId,
      assignmentId: null,
      source: "reused",
      grade: 3,
      reason: `豁免复用：${reason}`,
      judgeId: null,
    });

    const p2 = await pairOf(exempt2PairId);
    expect(p2).toMatchObject({ status: "finalized", reuseFlag: 1, prevGrade: 1 });
    const j2 = await judgmentsOf(exempt2PairId);
    expect(j2).toHaveLength(1);
    expect(j2[0]).toMatchObject({
      source: "reused",
      grade: 1,
      reason: `豁免复用：${reason}`,
    });

    // Exemption is a reference: no new gold label version, active rows untouched.
    const after = await labelsFor(["p-exempt1", "p-exempt2"]);
    expect(after).toHaveLength(2);
    expect(after.every((l) => l.version === 1 && l.active === 1)).toBe(true);

    // Skipped ids were not touched.
    expect((await pairOf(fresh4PairId)).status).toBe("pending");
    expect((await pairOf(queuePairIds["p-title"])).status).toBe("invalidated");
  });
});

describe("rejudge persistence across later imports", () => {
  it("does not invalidate a rejudged pair again when an unrelated row is imported", async () => {
    const roundId = crypto.randomUUID();
    const productId = "p-rejudge-then-reimport";
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "rejudge-then-reimport",
      status: "draft",
    });
    await db.insert(goldLabels).values({
      id: crypto.randomUUID(),
      projectId,
      queryId,
      productId,
      grade: 2,
      fingerprint: "fp-rejudge-before-import",
      version: 1,
      source: "human",
      active: 1,
    });

    const firstImport = await fetchRound(`/${roundId}/import-results`, {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        format: "jsonl",
        content: JSON.stringify({
          query: "shared query",
          product_id: productId,
          title: "Changed Product",
          rank: 1,
        }),
      }),
    });
    expect(firstImport.status).toBe(201);
    const importedPairs = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    const rejudgedPairId = importedPairs[0].id;
    expect(importedPairs[0].status).toBe("invalidated");

    const resolved = await resolve(roundId, adminCookie, {
      pair_ids: [rejudgedPairId],
      action: "rejudge",
    });
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toEqual({ resolved: 1, skipped: 0 });

    const secondImport = await fetchRound(`/${roundId}/import-results`, {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        format: "jsonl",
        content: JSON.stringify({
          query: "shared query",
          product_id: "p-unrelated-later-import",
          title: "Unrelated New Product",
          rank: 2,
        }),
      }),
    });
    expect(secondImport.status).toBe(201);
    expect(await secondImport.json()).toMatchObject({
      pairs_created: 1,
      reuse: { reused: 0, invalidated: 0, fresh: 1 },
    });

    const rejudged = await pairOf(rejudgedPairId);
    expect(rejudged).toMatchObject({
      status: "pending",
      skipReuseDetection: 1,
      prevGrade: null,
      prevFingerprint: null,
    });
    const unrelated = await db
      .select()
      .from(pairs)
      .where(and(eq(pairs.roundId, roundId), eq(pairs.productId, "p-unrelated-later-import")));
    expect(unrelated[0]).toMatchObject({ status: "pending", skipReuseDetection: 0 });

    const started = await fetchRound(`/${roundId}/start`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ round: { status: "rating" } });
  });
});

describe("concurrent invalidation resolution", () => {
  async function makeQueuedPair(roundId: string, productId: string): Promise<string> {
    const snapshotId = await makeSnapshot(roundId, productId, {
      title: `Current ${productId}`,
      category: "cat-race",
      imageUrl: "http://img/race",
      price: "1.00",
      attrs: null,
    });
    const pairId = crypto.randomUUID();
    await db.insert(pairs).values({
      id: pairId,
      roundId,
      queryId,
      productId,
      snapshotId,
      rank: 1,
      status: "invalidated",
      prevGrade: 3,
      prevFingerprint: "fp-before-race",
    });
    return pairId;
  }

  async function makeRaceRound(name: string): Promise<string> {
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({ id: roundId, projectId, name, status: "draft" });
    return roundId;
  }

  it("lets only one of two concurrent reuse resolutions write a judgment", async () => {
    const roundId = await makeRaceRound("race-reuse-reuse");
    const pairId = await makeQueuedPair(roundId, "p-race-same-action");

    // Workerd/D1 serializes writes locally; Promise.all reproduces the two
    // stale reads and the final-state invariants are the portable assertion.
    const responses = await Promise.all([
      resolve(roundId, adminCookie, { pair_ids: [pairId], action: "reuse", reason: "same" }),
      resolve(roundId, pmCookie, { pair_ids: [pairId], action: "reuse", reason: "same" }),
    ]);
    expect(responses.map((res) => res.status)).toEqual([200, 200]);
    const bodies = (await Promise.all(responses.map((res) => res.json()))) as Array<{
      resolved: number;
      skipped: number;
    }>;
    expect(bodies.reduce((sum, body) => sum + body.resolved, 0)).toBe(1);
    expect(bodies.reduce((sum, body) => sum + body.skipped, 0)).toBe(1);

    expect(await pairOf(pairId)).toMatchObject({ status: "finalized", reuseFlag: 1 });
    expect(await judgmentsOf(pairId)).toHaveLength(1);
  });

  it("leaves exactly one legal terminal state when reuse and rejudge race", async () => {
    const roundId = await makeRaceRound("race-reuse-rejudge");
    const pairId = await makeQueuedPair(roundId, "p-race-opposite-actions");

    const responses = await Promise.all([
      resolve(roundId, adminCookie, { pair_ids: [pairId], action: "reuse", reason: "race" }),
      resolve(roundId, pmCookie, { pair_ids: [pairId], action: "rejudge" }),
    ]);
    expect(responses.map((res) => res.status)).toEqual([200, 200]);
    const bodies = (await Promise.all(responses.map((res) => res.json()))) as Array<{
      resolved: number;
      skipped: number;
    }>;
    expect(bodies.reduce((sum, body) => sum + body.resolved, 0)).toBe(1);
    expect(bodies.reduce((sum, body) => sum + body.skipped, 0)).toBe(1);

    const pair = await pairOf(pairId);
    const writtenJudgments = await judgmentsOf(pairId);
    if (pair.status === "finalized") {
      expect(pair).toMatchObject({
        status: "finalized",
        reuseFlag: 1,
        prevGrade: 3,
        prevFingerprint: "fp-before-race",
      });
      expect(writtenJudgments).toHaveLength(1);
      expect(writtenJudgments[0].source).toBe("reused");
    } else {
      expect(pair).toMatchObject({
        status: "pending",
        reuseFlag: 0,
        prevGrade: null,
        prevFingerprint: null,
        skipReuseDetection: 1,
      });
      expect(writtenJudgments).toHaveLength(0);
    }
  });
});

describe("large invalidation queues", () => {
  it("returns all 60 product/fingerprint history matches without exceeding D1 bind limits", async () => {
    const historyRoundId = crypto.randomUUID();
    const queueRoundId = crypto.randomUUID();
    await db.insert(evalRounds).values([
      { id: historyRoundId, projectId, name: "large-queue-history", status: "done" },
      { id: queueRoundId, projectId, name: "large-queue-get", status: "draft" },
    ]);

    const historySnapshots: Array<typeof productSnapshots.$inferInsert> = [];
    const currentSnapshots: Array<typeof productSnapshots.$inferInsert> = [];
    const queuedPairs: Array<typeof pairs.$inferInsert> = [];
    for (let i = 0; i < 60; i++) {
      const productId = `bulk-get-${i}`;
      const previousFingerprint = `bulk-get-previous-fp-${i}`;
      const currentSnapshotId = crypto.randomUUID();
      historySnapshots.push({
        id: crypto.randomUUID(),
        projectId,
        productId,
        title: `Before ${i}`,
        category: "bulk",
        fingerprint: previousFingerprint,
        roundId: historyRoundId,
      });
      currentSnapshots.push({
        id: currentSnapshotId,
        projectId,
        productId,
        title: `After ${i}`,
        category: "bulk",
        fingerprint: `bulk-get-current-fp-${i}`,
        roundId: queueRoundId,
      });
      queuedPairs.push({
        id: crypto.randomUUID(),
        roundId: queueRoundId,
        queryId,
        productId,
        snapshotId: currentSnapshotId,
        rank: i + 1,
        status: "invalidated",
        prevGrade: 2,
        prevFingerprint: previousFingerprint,
      });
    }
    await insertSnapshotRows(historySnapshots);
    await insertSnapshotRows(currentSnapshots);
    await insertPairRows(queuedPairs);

    const res = await getQueue(queueRoundId, adminCookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: QueueItem[] };
    expect(body.items).toHaveLength(60);
    const byProduct = new Map(body.items.map((item) => [item.product_id, item]));
    for (let i = 0; i < 60; i++) {
      const item = byProduct.get(`bulk-get-${i}`);
      expect(item).toMatchObject({
        previous_snapshot: { title: `Before ${i}` },
        current_snapshot: { title: `After ${i}` },
        changed_fields: ["title"],
      });
    }
  });

  it("resolves 100 requested pair ids without exceeding D1 bind limits", async () => {
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "large-queue-resolve",
      status: "draft",
    });
    const snapshots: Array<typeof productSnapshots.$inferInsert> = [];
    const queuedPairs: Array<typeof pairs.$inferInsert> = [];
    const pairIds: string[] = [];
    for (let i = 0; i < 100; i++) {
      const snapshotId = crypto.randomUUID();
      const pairId = crypto.randomUUID();
      const productId = `bulk-resolve-${i}`;
      pairIds.push(pairId);
      snapshots.push({
        id: snapshotId,
        projectId,
        productId,
        title: `Resolve ${i}`,
        fingerprint: `bulk-resolve-current-fp-${i}`,
        roundId,
      });
      queuedPairs.push({
        id: pairId,
        roundId,
        queryId,
        productId,
        snapshotId,
        rank: i + 1,
        status: "invalidated",
        prevGrade: 2,
        prevFingerprint: `bulk-resolve-previous-fp-${i}`,
      });
    }
    await insertSnapshotRows(snapshots);
    await insertPairRows(queuedPairs);

    const res = await resolve(roundId, adminCookie, { pair_ids: pairIds, action: "rejudge" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ resolved: 100, skipped: 0 });
    const stored = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    expect(stored).toHaveLength(100);
    expect(stored.every((pair) => pair.status === "pending")).toBe(true);
    expect(stored.every((pair) => pair.skipReuseDetection === 1)).toBe(true);
  });
});

describe("non-draft round", () => {
  it("returns 409 round_not_draft when resolving", async () => {
    const res = await resolve(round5Id, adminCookie, {
      pair_ids: [nondraftPairId],
      action: "rejudge",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "round_not_draft" });
    expect((await pairOf(nondraftPairId)).status).toBe("invalidated");
  });

  it("GET stays readable on a non-draft round", async () => {
    const res = await getQueue(round5Id, adminCookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: QueueItem[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      pair_id: nondraftPairId,
      product_id: "p-nondraft",
      prev_grade: 2,
      previous_snapshot: null,
      changed_fields: [],
    });
  });
});
