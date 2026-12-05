/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { encryptCredential } from "@queryjudge/core/crypto/credentials";
import { createDb, type DrizzleDb } from "../src/db/client";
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
  searchSources,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import {
  handleFetchBatch,
  setConsumerFetchImpl,
  type FetchBatch,
  type FetchMessageBody,
} from "@queryjudge/core/judging/fetch-consumer";
import { productFingerprint, queryHash } from "@queryjudge/core/judging/fingerprint";
import { servicesFor } from "./helpers";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      CREDENTIAL_KEY?: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

let db: DrizzleDb;

// ---------------------------------------------------------------------------
// seeding helpers
// ---------------------------------------------------------------------------

const REQUEST_TPL = {
  method: "GET",
  path: "/search",
  headers: {},
  query_params: { q: "{{query}}", size: "{{size}}" },
};

const RESPONSE_MAP = {
  items: "$.items",
  fields: {
    product_id: "$.id",
    title: "$.title",
    category: "$.category",
    image_url: "$.image",
    price: "$.price",
    attrs: { brand: "$.brand" },
  },
};

interface Seed {
  tenantId: string;
  projectId: string;
  roundId: string;
  sourceId: string;
  queryIds: string[];
}

/** Seeds a collecting round with one pending fetch job per query. */
async function seedRound(opts: {
  queryTexts?: string[];
  topN?: number;
  authConfig?: string;
  attempts?: number;
}): Promise<Seed> {
  const tenantId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const sourceId = crypto.randomUUID();
  const roundId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "T" });
  await db.insert(projects).values({ id: projectId, tenantId, name: "P" });
  await db.insert(searchSources).values({
    id: sourceId,
    projectId,
    name: "src",
    type: "generic",
    endpoint: "https://search.example.com",
    authConfig:
      opts.authConfig ?? JSON.stringify({ type: "none", name: "", value: "" }),
    requestTpl: JSON.stringify(REQUEST_TPL),
    responseMap: JSON.stringify(RESPONSE_MAP),
  });
  await db.insert(evalRounds).values({
    id: roundId,
    projectId,
    name: "collecting-round",
    status: "collecting",
    config: JSON.stringify({ top_n: opts.topN ?? 20 }),
    searchSourceId: sourceId,
  });
  const queryIds: string[] = [];
  for (const text of opts.queryTexts ?? ["coffee maker"]) {
    const queryId = crypto.randomUUID();
    await db.insert(queries).values({
      id: queryId,
      projectId,
      text,
      hash: queryHash(text),
    });
    await db.insert(fetchJobs).values({
      id: crypto.randomUUID(),
      roundId,
      queryId,
      attempts: opts.attempts ?? 0,
    });
    queryIds.push(queryId);
  }
  return { tenantId, projectId, roundId, sourceId, queryIds };
}

// ---------------------------------------------------------------------------
// mock batch / fetch stub
// ---------------------------------------------------------------------------

function mockBatch(bodies: FetchMessageBody[]) {
  const acked: string[] = [];
  const retried: string[] = [];
  const batch: FetchBatch = {
    messages: bodies.map((body) => ({
      body,
      ack: () => acked.push(body.query_id),
      retry: () => retried.push(body.query_id),
    })),
  };
  return { batch, acked, retried };
}

interface StubProduct {
  id: string;
  title: string;
  category?: string;
  image?: string;
  price?: string;
  brand?: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Installs a fetch stub. `handler` receives the request URL and returns the
 *  products (or throws / returns a Response for failure injection). */
function stubFetch(
  handler: (url: string) => StubProduct[] | Response,
): { calls: string[] } {
  const calls: string[] = [];
  setConsumerFetchImpl(async (input) => {
    const url = String(input);
    calls.push(url);
    const out = handler(url);
    if (out instanceof Response) return out;
    return jsonResponse({ items: out });
  });
  return { calls };
}

async function jobsOf(roundId: string) {
  return db.select().from(fetchJobs).where(eq(fetchJobs.roundId, roundId));
}

async function roundStatus(roundId: string): Promise<string> {
  const rows = await db
    .select({ status: evalRounds.status })
    .from(evalRounds)
    .where(eq(evalRounds.id, roundId));
  return rows[0].status;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  env.CREDENTIAL_KEY = HEX_KEY;
});

afterEach(() => {
  setConsumerFetchImpl(null);
});

// ---------------------------------------------------------------------------
// tests
// ---------------------------------------------------------------------------

describe("handleFetchBatch", () => {
  it("persists snapshots/pairs like import-results and flips the round to draft after the last job", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker", "running shoes"] });
    stubFetch((url) => {
      if (url.includes("coffee+maker")) {
        return [
          { id: "p1", title: "Coffee Maker 2000", category: "kitchen", image: "http://img/p1.jpg", price: "299", brand: "acme" },
          { id: "p2", title: "Tea Pot" },
        ];
      }
      // Same product p1 returned for a second query: the snapshot must be
      // reused (one snapshot per round+product), a second pair created.
      return [{ id: "p1", title: "Coffee Maker 2000", category: "kitchen" }];
    });

    const bodies = seed.queryIds.map((query_id) => ({
      round_id: seed.roundId,
      query_id,
    }));
    const { batch, acked, retried } = mockBatch(bodies);
    await handleFetchBatch(servicesFor(env as Env), batch);

    expect(acked.sort()).toEqual([...seed.queryIds].sort());
    expect(retried).toEqual([]);

    // Jobs: all success, one attempt each, no error.
    const jobs = await jobsOf(seed.roundId);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job.status).toBe("success");
      expect(job.attempts).toBe(1);
      expect(job.error).toBeNull();
    }

    // Snapshots: p1 + p2 only (p1 shared across both queries).
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, seed.roundId));
    expect(snapshots).toHaveLength(2);
    const p1 = snapshots.find((s) => s.productId === "p1")!;
    expect(p1.title).toBe("Coffee Maker 2000");
    expect(p1.category).toBe("kitchen");
    expect(p1.imageUrl).toBe("http://img/p1.jpg");
    expect(p1.price).toBe("299");
    expect(JSON.parse(p1.attrs!)).toEqual({ brand: "acme" });
    // Fingerprint matches the same computation import-results performs.
    const expectedFingerprint = await productFingerprint(
      ["title", "category", "image_url", "price"],
      {
        title: "Coffee Maker 2000",
        category: "kitchen",
        image_url: "http://img/p1.jpg",
        price: "299",
        attrs: '{"brand":"acme"}',
        product_id: "p1",
      },
    );
    expect(p1.fingerprint).toBe(expectedFingerprint);

    // Pairs: 3 total, ranks are the connector's 1-based deduped ranks.
    const pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, seed.roundId));
    expect(pairRows).toHaveLength(3);
    const key = (p: (typeof pairRows)[number]) =>
      `${p.queryId}|${p.productId}`;
    const byKey = new Map(pairRows.map((p) => [key(p), p]));
    expect(byKey.get(`${seed.queryIds[0]}|p1`)).toMatchObject({
      rank: 1,
      status: "pending",
      snapshotId: p1.id,
    });
    expect(byKey.get(`${seed.queryIds[0]}|p2`)!.rank).toBe(2);
    expect(byKey.get(`${seed.queryIds[1]}|p1`)).toMatchObject({
      rank: 1,
      snapshotId: p1.id, // snapshot reused across queries
    });

    // Round released to draft once every job resolved.
    expect(await roundStatus(seed.roundId)).toBe("draft");
  });

  it("stays collecting while jobs are still pending", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker", "running shoes"] });
    stubFetch(() => [{ id: "p1", title: "Coffee Maker 2000" }]);

    // Process only the first of two jobs.
    const { batch } = mockBatch([
      { round_id: seed.roundId, query_id: seed.queryIds[0] },
    ]);
    await handleFetchBatch(servicesFor(env as Env), batch);
    expect(await roundStatus(seed.roundId)).toBe("collecting");

    const jobs = await jobsOf(seed.roundId);
    expect(jobs.map((j) => j.status).sort()).toEqual(["pending", "success"]);
  });

  it("is idempotent on message redelivery", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    stubFetch(() => [{ id: "p1", title: "Coffee Maker 2000" }]);

    const body = { round_id: seed.roundId, query_id: seed.queryIds[0] };
    await handleFetchBatch(servicesFor(env as Env), mockBatch([body]).batch);
    // Redelivery of the same message (at-least-once): job already success.
    const second = mockBatch([body]);
    await handleFetchBatch(servicesFor(env as Env), second.batch);
    expect(second.acked).toEqual([seed.queryIds[0]]);

    const pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, seed.roundId));
    expect(pairRows).toHaveLength(1);
    const jobs = await jobsOf(seed.roundId);
    expect(jobs[0].attempts).toBe(1); // not incremented by the redelivery
  });

  it("dedupes against pairs that already exist in the round", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    // Pre-existing snapshot + pair for p9 (e.g. from an earlier import into
    // the same round): the fetched p9 must reuse the snapshot and NOT
    // create a duplicate pair.
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId: seed.projectId,
      productId: "p9",
      title: "Existing Snapshot",
      fingerprint: "f".repeat(64),
      roundId: seed.roundId,
    });
    await db.insert(pairs).values({
      id: crypto.randomUUID(),
      roundId: seed.roundId,
      queryId: seed.queryIds[0],
      productId: "p9",
      snapshotId,
      rank: 7,
    });
    stubFetch(() => [
      { id: "p9", title: "Existing Snapshot" },
      { id: "p10", title: "Fresh One" },
    ]);

    await handleFetchBatch(
      servicesFor(env as Env),
      mockBatch([{ round_id: seed.roundId, query_id: seed.queryIds[0] }]).batch,
    );

    const pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, seed.roundId));
    expect(pairRows).toHaveLength(2); // p9 pair kept as-is, p10 added
    expect(pairRows.find((p) => p.productId === "p9")).toMatchObject({
      rank: 7,
      snapshotId,
    });
    const snapshots = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.roundId, seed.roundId));
    expect(snapshots).toHaveLength(2); // no duplicate p9 snapshot
  });

  it("marks the job failed with a sanitized error and still advances an all-failed round to draft", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    stubFetch(() => jsonResponse({ error: "boom" }, 500));

    const { batch, acked, retried } = mockBatch([
      { round_id: seed.roundId, query_id: seed.queryIds[0] },
    ]);
    await handleFetchBatch(servicesFor(env as Env), batch);
    expect(acked).toEqual([seed.queryIds[0]]);
    expect(retried).toEqual([]); // outcome lives on the job row; no redelivery

    const jobs = await jobsOf(seed.roundId);
    expect(jobs[0].status).toBe("failed");
    expect(jobs[0].attempts).toBe(1);
    expect(jobs[0].error).toContain("HTTP 500");
    // All jobs failed — the round still leaves collecting so the PM can act.
    expect(await roundStatus(seed.roundId)).toBe("draft");
  });

  it("increments attempts across processings and refuses jobs at the 3-attempt cap", async () => {
    const seed = await seedRound({
      queryTexts: ["coffee maker", "running shoes"],
      attempts: 1,
    });
    const { calls } = stubFetch(() => jsonResponse({}, 500));

    // First failure: attempts 1 → 2.
    await handleFetchBatch(
      servicesFor(env as Env),
      mockBatch([{ round_id: seed.roundId, query_id: seed.queryIds[0] }]).batch,
    );
    let jobs = await db
      .select()
      .from(fetchJobs)
      .where(
        and(
          eq(fetchJobs.roundId, seed.roundId),
          eq(fetchJobs.queryId, seed.queryIds[0]),
        ),
      );
    expect(jobs[0]).toMatchObject({ status: "failed", attempts: 2 });

    // A job reset to pending at the cap is failed permanently WITHOUT a fetch.
    await db
      .update(fetchJobs)
      .set({ status: "pending", attempts: 3, error: null })
      .where(eq(fetchJobs.id, jobs[0].id));
    const callsBefore = calls.length;
    await handleFetchBatch(
      servicesFor(env as Env),
      mockBatch([{ round_id: seed.roundId, query_id: seed.queryIds[0] }]).batch,
    );
    expect(calls.length).toBe(callsBefore);
    jobs = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.id, jobs[0].id));
    expect(jobs[0]).toMatchObject({ status: "failed", attempts: 3 });
    expect(jobs[0].error).toContain("exhausted");
  });

  it("runs reuse detection when the round completes (matching gold label finalizes the pair)", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    const product = {
      id: "p1",
      title: "Coffee Maker 2000",
      category: "kitchen",
      image: "http://img/p1.jpg",
      price: "299",
      brand: "acme",
    };
    // Precompute the fingerprint the snapshot will get, then attach an
    // active gold label with it → the pair must be finalized by reuse.
    const fingerprint = await productFingerprint(
      ["title", "category", "image_url", "price"],
      {
        title: product.title,
        category: product.category,
        image_url: product.image,
        price: product.price,
        attrs: '{"brand":"acme"}',
        product_id: product.id,
      },
    );
    await db.insert(goldLabels).values({
      id: crypto.randomUUID(),
      projectId: seed.projectId,
      queryId: seed.queryIds[0],
      productId: "p1",
      grade: 3,
      fingerprint,
      version: 2,
      source: "human",
    });
    stubFetch(() => [product]);

    await handleFetchBatch(
      servicesFor(env as Env),
      mockBatch([{ round_id: seed.roundId, query_id: seed.queryIds[0] }]).batch,
    );

    const pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, seed.roundId));
    expect(pairRows[0]).toMatchObject({ status: "finalized", reuseFlag: 1 });
    const reusedJudgments = await db
      .select()
      .from(judgments)
      .where(eq(judgments.pairId, pairRows[0].id));
    expect(reusedJudgments).toHaveLength(1);
    expect(reusedJudgments[0]).toMatchObject({ source: "reused", grade: 3 });
    expect(await roundStatus(seed.roundId)).toBe("draft");
  });

  it("honors the round's top_n config", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"], topN: 1 });
    const { calls } = stubFetch(() => [
      { id: "p1", title: "One" },
      { id: "p2", title: "Two" },
    ]);

    await handleFetchBatch(
      servicesFor(env as Env),
      mockBatch([{ round_id: seed.roundId, query_id: seed.queryIds[0] }]).batch,
    );

    expect(calls[0]).toContain("size=1");
    const pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, seed.roundId));
    expect(pairRows).toHaveLength(1);
    expect(pairRows[0].productId).toBe("p1");
  });

  it("decrypts the source credential and never leaks it into job errors", async () => {
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(HEX_KEY.match(/.{2}/g)!.map((h) => parseInt(h, 16))),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
    const secret = "seekrit-token-123";
    const authConfig = JSON.stringify({
      type: "query",
      name: "api_key",
      value: await encryptCredential(key, secret),
    });
    const seed = await seedRound({ queryTexts: ["coffee maker"], authConfig });
    const { calls } = stubFetch((url) => {
      // A failing endpoint may echo the request URL — the connector must
      // scrub the secret out of the surfaced message.
      throw new Error(`fetch failed: GET ${url} ECONNREFUSED`);
    });

    await handleFetchBatch(
      servicesFor(env as Env),
      mockBatch([{ round_id: seed.roundId, query_id: seed.queryIds[0] }]).batch,
    );

    // The credential reached the outgoing request (auth.type=query)…
    expect(calls[0]).toContain(`api_key=${secret}`);
    const jobs = await jobsOf(seed.roundId);
    expect(jobs[0].status).toBe("failed");
    // …but the stored error is sanitized.
    expect(jobs[0].error).not.toContain(secret);
    expect(jobs[0].error).toContain("[redacted]");
  });

  it("fails the job with a fixed message when the credential cannot be decrypted", async () => {
    const seed = await seedRound({
      queryTexts: ["coffee maker"],
      authConfig: JSON.stringify({
        type: "header",
        name: "Authorization",
        value: "enc:v1:not-base64:tampered",
      }),
    });
    const { calls } = stubFetch(() => [{ id: "p1", title: "X" }]);

    await handleFetchBatch(
      servicesFor(env as Env),
      mockBatch([{ round_id: seed.roundId, query_id: seed.queryIds[0] }]).batch,
    );

    expect(calls).toEqual([]); // fetch never attempted
    const jobs = await jobsOf(seed.roundId);
    expect(jobs[0].status).toBe("failed");
    expect(jobs[0].error).toBe(
      "Credential could not be decrypted or key is not configured",
    );
    expect(await roundStatus(seed.roundId)).toBe("draft");
  });

  it("acks messages for unknown jobs without side effects", async () => {
    const { batch, acked } = mockBatch([
      { round_id: crypto.randomUUID(), query_id: crypto.randomUUID() },
    ]);
    await handleFetchBatch(servicesFor(env as Env), batch);
    expect(acked).toHaveLength(1);
  });

  it("retries (not acks) the message on systemic D1 errors and leaves the job pending", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    const { calls } = stubFetch(() => [{ id: "p1", title: "Coffee Maker 2000" }]);
    // Simulate a D1 outage: every statement prepare throws.
    const brokenDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return () => {
            throw new Error("D1_ERROR: disk I/O error");
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { batch, acked, retried } = mockBatch([
      { round_id: seed.roundId, query_id: seed.queryIds[0] },
    ]);
    await handleFetchBatch(servicesFor({ ...env, DB: brokenDb } as Env), batch);

    // Handed back to the queue — not acked, so redelivery can recover.
    expect(acked).toEqual([]);
    expect(retried).toEqual([seed.queryIds[0]]);
    expect(errorSpy).toHaveBeenCalled();
    // The job row is untouched: not marked failed, no attempt recorded,
    // never fetched — the round stays collecting, recoverable by redelivery.
    const jobs = await jobsOf(seed.roundId);
    expect(jobs[0]).toMatchObject({
      status: "pending",
      attempts: 0,
      error: null,
    });
    expect(calls).toEqual([]);
    expect(await roundStatus(seed.roundId)).toBe("collecting");
    errorSpy.mockRestore();
  });

  it("redelivery of an already-resolved job still releases a round stuck collecting", async () => {
    // Aftermath of a systemic failure during the first finalize: the job
    // resolved but the round never flipped. Queue redelivery must finish
    // the finalize instead of only skipping the fetch.
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    await db
      .update(fetchJobs)
      .set({ status: "success", attempts: 1 })
      .where(eq(fetchJobs.roundId, seed.roundId));

    const { batch, acked, retried } = mockBatch([
      { round_id: seed.roundId, query_id: seed.queryIds[0] },
    ]);
    await handleFetchBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.queryIds[0]]);
    expect(retried).toEqual([]);
    expect(await roundStatus(seed.roundId)).toBe("draft");
  });
});

// ---------------------------------------------------------------------------
// POST /api/rounds/:id/fetch/retry (M6 Task 6)
// ---------------------------------------------------------------------------

const BASE = "http://example.com";

/** Creates a user + membership and returns a session cookie (email must be
 *  unique across tests — derive it from the random user id). */
async function makeCookie(
  tenantId: string,
  role: MembershipRole,
): Promise<string> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email: `${userId}@example.com`,
    name: "U",
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId,
    role,
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId });
  return `re_session=${token}`;
}

function postRetry(roundId: string, cookie: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${roundId}/fetch/retry`, {
    method: "POST",
    headers: { cookie },
  });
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

/** Seeds tenant/project/source + query library (no round, no jobs) so the
 *  round can be created over HTTP with real queue dispatch. */
async function seedLibrary(queryTexts: string[]): Promise<{
  tenantId: string;
  projectId: string;
  sourceId: string;
  queryIds: string[];
}> {
  const tenantId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const sourceId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "T" });
  await db.insert(projects).values({ id: projectId, tenantId, name: "P" });
  await db.insert(searchSources).values({
    id: sourceId,
    projectId,
    name: "src",
    type: "generic",
    endpoint: "https://search.example.com",
    authConfig: JSON.stringify({ type: "none", name: "", value: "" }),
    requestTpl: JSON.stringify(REQUEST_TPL),
    responseMap: JSON.stringify(RESPONSE_MAP),
  });
  const queryIds: string[] = [];
  for (const text of queryTexts) {
    const queryId = crypto.randomUUID();
    await db.insert(queries).values({
      id: queryId,
      projectId,
      text,
      hash: queryHash(text),
    });
    queryIds.push(queryId);
  }
  return { tenantId, projectId, sourceId, queryIds };
}

describe("POST /api/rounds/:id/fetch/retry", () => {
  it("retries failed jobs end-to-end: reset + redispatch, round returns to draft, reuse detection runs incrementally", async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `query-${i + 1}`);
    const lib = await seedLibrary(texts);
    const admin = await makeCookie(lib.tenantId, "project_manager");

    // Active gold labels whose fingerprints match the snapshots the fetch
    // will persist: prod-1 (arrives in the first pass) and prod-8 (only
    // arrives once its query's job is retried).
    for (const queryIdx of [0, 7]) {
      const i = queryIdx + 1;
      const fingerprint = await productFingerprint(
        ["title", "category", "image_url", "price"],
        {
          title: `Product ${i}`,
          category: "cat",
          image_url: `http://img/${i}.jpg`,
          price: "10",
          attrs: '{"brand":"acme"}',
          product_id: `prod-${i}`,
        },
      );
      await db.insert(goldLabels).values({
        id: crypto.randomUUID(),
        projectId: lib.projectId,
        queryId: lib.queryIds[queryIdx],
        productId: `prod-${i}`,
        grade: 3,
        fingerprint,
        version: 1,
        source: "human",
      });
    }

    // Phase 1: queries 8-10 fail at the source.
    let failing = true;
    setConsumerFetchImpl(async (input) => {
      const url = String(input);
      const i = Number(/q=query-(\d+)/.exec(url)![1]);
      if (failing && i >= 8) return jsonResponse({ error: "boom" }, 500);
      return jsonResponse({
        items: [
          {
            id: `prod-${i}`,
            title: `Product ${i}`,
            category: "cat",
            image: `http://img/${i}.jpg`,
            price: "10",
            brand: "acme",
          },
        ],
      });
    });

    const created = await SELF.fetch(
      `${BASE}/api/projects/${lib.projectId}/rounds`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: admin },
        body: JSON.stringify({ name: "R", search_source_id: lib.sourceId }),
      },
    );
    expect(created.status).toBe(201);
    const roundId = ((await created.json()) as { round: { id: string } })
      .round.id;

    // The miniflare queue dispatches to the real consumer; wait until every
    // job resolved and the round was released to draft.
    await waitFor(async () => (await roundStatus(roundId)) === "draft");

    let jobs = await jobsOf(roundId);
    expect(jobs.filter((j) => j.status === "success")).toHaveLength(7);
    expect(jobs.filter((j) => j.status === "failed")).toHaveLength(3);
    let pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, roundId));
    expect(pairRows).toHaveLength(7);
    // First-pass reuse: prod-1's pair was finalized by its gold label.
    const reusedFirst = pairRows.find((p) => p.productId === "prod-1")!;
    expect(reusedFirst).toMatchObject({ status: "finalized", reuseFlag: 1 });
    const firstJudgments = await db
      .select()
      .from(judgments)
      .where(eq(judgments.pairId, reusedFirst.id));
    expect(firstJudgments).toHaveLength(1);

    // Retry: the source is healthy again.
    failing = false;
    const res = await postRetry(roundId, admin);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 3 });

    // The retried jobs re-resolve and the round returns to draft.
    await waitFor(async () => (await roundStatus(roundId)) === "draft");

    jobs = await jobsOf(roundId);
    expect(jobs.every((j) => j.status === "success")).toBe(true);
    const retriedIds = new Set(lib.queryIds.slice(7));
    for (const job of jobs.filter((j) => retriedIds.has(j.queryId))) {
      // attempts restarted at 0, then one successful fetch.
      expect(job).toMatchObject({ attempts: 1, error: null });
    }

    pairRows = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    expect(pairRows).toHaveLength(10);
    // Incremental reuse: the retried query's gold label finalizes its NEW pair…
    const reusedSecond = pairRows.find((p) => p.productId === "prod-8")!;
    expect(reusedSecond).toMatchObject({ status: "finalized", reuseFlag: 1 });
    const secondJudgments = await db
      .select()
      .from(judgments)
      .where(eq(judgments.pairId, reusedSecond.id));
    expect(secondJudgments).toHaveLength(1);
    expect(secondJudgments[0]).toMatchObject({ source: "reused", grade: 3 });
    // …while the first-pass reused pair is NOT reprocessed.
    const firstJudgmentsAfter = await db
      .select()
      .from(judgments)
      .where(eq(judgments.pairId, reusedFirst.id));
    expect(firstJudgmentsAfter).toHaveLength(1);
  });

  it("returns { retried: 0 } without touching jobs when nothing failed", async () => {
    const seed = await seedRound({
      queryTexts: ["coffee maker", "running shoes"],
    });
    const admin = await makeCookie(seed.tenantId, "tenant_admin");
    // Both jobs pending (seedRound sends no queue messages): a retry must
    // leave jobs and round exactly as-is.
    const res = await postRetry(seed.roundId, admin);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 0 });

    const jobs = await jobsOf(seed.roundId);
    expect(jobs.every((j) => j.status === "pending" && j.attempts === 0)).toBe(
      true,
    );
    expect(await roundStatus(seed.roundId)).toBe("collecting");
  });

  it("keeps a collecting round collecting while the retried job reruns", async () => {
    const seed = await seedRound({
      queryTexts: ["coffee maker", "running shoes"],
    });
    const admin = await makeCookie(seed.tenantId, "tenant_admin");
    // Job 1 failed; job 2 stays pending forever (seedRound dispatched no
    // message for it), so the round must remain collecting throughout.
    const jobs = await jobsOf(seed.roundId);
    const failedJob = jobs.find((j) => j.queryId === seed.queryIds[0])!;
    await db
      .update(fetchJobs)
      .set({ status: "failed", attempts: 1, error: "boom" })
      .where(eq(fetchJobs.id, failedJob.id));

    stubFetch(() => [{ id: "p1", title: "Coffee Maker 2000" }]);
    const res = await postRetry(seed.roundId, admin);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 1 });

    await waitFor(async () => {
      const rows = await db
        .select()
        .from(fetchJobs)
        .where(eq(fetchJobs.id, failedJob.id));
      return rows[0].status === "success";
    });
    const updated = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.id, failedJob.id));
    // attempts restarted at 0, then one successful fetch.
    expect(updated[0]).toMatchObject({
      status: "success",
      attempts: 1,
      error: null,
    });
    // The still-pending sibling keeps the round collecting.
    expect(await roundStatus(seed.roundId)).toBe("collecting");
  });

  it("rescues a stale pending job: reset + redispatch, then the round completes to draft", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    const admin = await makeCookie(seed.tenantId, "project_manager");
    // Stranded: the job's queue message was never sent (or exhausted its
    // retries) — pending with an updated_at older than the staleness window.
    await db
      .update(fetchJobs)
      .set({ updatedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(fetchJobs.roundId, seed.roundId));

    stubFetch(() => [{ id: "p1", title: "Coffee Maker 2000" }]);
    const res = await postRetry(seed.roundId, admin);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 1 });

    // The redispatched message is consumed for real (miniflare queue) and
    // the round completes.
    await waitFor(async () => (await roundStatus(seed.roundId)) === "draft");
    const jobs = await jobsOf(seed.roundId);
    expect(jobs[0]).toMatchObject({ status: "success", attempts: 1, error: null });
    const pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, seed.roundId));
    expect(pairRows).toHaveLength(1);
    expect(pairRows[0].productId).toBe("p1");
  });

  it("leaves fresh pending jobs untouched while rescuing stale ones", async () => {
    const seed = await seedRound({
      queryTexts: ["coffee maker", "running shoes"],
    });
    const admin = await makeCookie(seed.tenantId, "tenant_admin");
    // Only the first job is stale; the second is a normally-pending job
    // (just created) that must NOT be reset or redispatched.
    await db
      .update(fetchJobs)
      .set({ updatedAt: new Date(Date.now() - 11 * 60_000) })
      .where(
        and(
          eq(fetchJobs.roundId, seed.roundId),
          eq(fetchJobs.queryId, seed.queryIds[0]),
        ),
      );

    stubFetch(() => [{ id: "p1", title: "Coffee Maker 2000" }]);
    const res = await postRetry(seed.roundId, admin);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 1 });

    await waitFor(async () => {
      const rows = await db
        .select()
        .from(fetchJobs)
        .where(
          and(
            eq(fetchJobs.roundId, seed.roundId),
            eq(fetchJobs.queryId, seed.queryIds[0]),
          ),
        );
      return rows[0].status === "success";
    });

    const fresh = await db
      .select()
      .from(fetchJobs)
      .where(
        and(
          eq(fetchJobs.roundId, seed.roundId),
          eq(fetchJobs.queryId, seed.queryIds[1]),
        ),
      );
    expect(fresh[0]).toMatchObject({ status: "pending", attempts: 0, error: null });
    // The still-pending fresh job keeps the round collecting.
    expect(await roundStatus(seed.roundId)).toBe("collecting");
  });

  it("rescues a round stuck collecting with every job resolved: nothing to redispatch, so the finalize runs", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    const admin = await makeCookie(seed.tenantId, "project_manager");
    // Endgame: the job resolved (success) but the round's finalize never ran
    // (a systemic failure outlived the queue's retries) — the round is stuck
    // collecting with zero pending/failed jobs, so there is nothing to
    // redispatch. The retry endpoint is the rescue path: it must re-run the
    // finalize instead of leaving the round stranded.
    const jobs = await jobsOf(seed.roundId);
    await db
      .update(fetchJobs)
      .set({ status: "success", attempts: 1, error: null })
      .where(eq(fetchJobs.id, jobs[0].id));
    expect(await roundStatus(seed.roundId)).toBe("collecting");

    const res = await postRetry(seed.roundId, admin);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 0 });

    // The re-run finalize released the round to draft.
    expect(await roundStatus(seed.roundId)).toBe("draft");
  });

  it("rejects rounds that are not collecting/draft (409 round_not_retryable)", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    const admin = await makeCookie(seed.tenantId, "tenant_admin");
    const jobs = await jobsOf(seed.roundId);
    await db
      .update(fetchJobs)
      .set({ status: "failed", attempts: 1, error: "boom" })
      .where(eq(fetchJobs.id, jobs[0].id));
    await db
      .update(evalRounds)
      .set({ status: "rating" })
      .where(eq(evalRounds.id, seed.roundId));

    const res = await postRetry(seed.roundId, admin);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "round_not_retryable" });

    // Nothing was reset.
    const after = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.id, jobs[0].id));
    expect(after[0]).toMatchObject({
      status: "failed",
      attempts: 1,
      error: "boom",
    });
    expect(await roundStatus(seed.roundId)).toBe("rating");
  });

  it("forbids raters (403) and hides cross-tenant rounds (404)", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    const rater = await makeCookie(seed.tenantId, "rater");
    const forbidden = await postRetry(seed.roundId, rater);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "forbidden" });

    const otherTenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: otherTenantId, name: "Other" });
    const outsider = await makeCookie(otherTenantId, "tenant_admin");
    const missing = await postRetry(seed.roundId, outsider);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
  });
});
