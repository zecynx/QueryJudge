/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { encryptCredential } from "../src/crypto/credentials";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  fetchJobs,
  goldLabels,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  searchSources,
  tenants,
} from "../src/db/schema";
import type { Env } from "../src/env";
import {
  handleFetchBatch,
  setConsumerFetchImpl,
  type FetchBatch,
  type FetchMessageBody,
} from "../src/judging/fetch-consumer";
import { productFingerprint, queryHash } from "../src/judging/fingerprint";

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
    await handleFetchBatch(env as Env, batch);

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
    await handleFetchBatch(env as Env, batch);
    expect(await roundStatus(seed.roundId)).toBe("collecting");

    const jobs = await jobsOf(seed.roundId);
    expect(jobs.map((j) => j.status).sort()).toEqual(["pending", "success"]);
  });

  it("is idempotent on message redelivery", async () => {
    const seed = await seedRound({ queryTexts: ["coffee maker"] });
    stubFetch(() => [{ id: "p1", title: "Coffee Maker 2000" }]);

    const body = { round_id: seed.roundId, query_id: seed.queryIds[0] };
    await handleFetchBatch(env as Env, mockBatch([body]).batch);
    // Redelivery of the same message (at-least-once): job already success.
    const second = mockBatch([body]);
    await handleFetchBatch(env as Env, second.batch);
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
      env as Env,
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
    await handleFetchBatch(env as Env, batch);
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
      env as Env,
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
      env as Env,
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
      env as Env,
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
      env as Env,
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
      env as Env,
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
      env as Env,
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
    await handleFetchBatch(env as Env, batch);
    expect(acked).toHaveLength(1);
  });
});
