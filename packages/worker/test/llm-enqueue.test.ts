/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  goldLabels,
  llmConfigs,
  llmJobs,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  searchSources,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { setConsumerFetchImpl } from "@queryjudge/core/judging/fetch-consumer";
import { productFingerprint, queryHash } from "@queryjudge/core/judging/fingerprint";
import {
  DEFAULT_CASCADE_ROUTING,
  enqueueLlmJobs,
  parseRoundJudging,
} from "@queryjudge/core/llm/enqueue";
import { servicesFor } from "./helpers";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      LLM_ANNOTATE?: Queue;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";
/** The project's default fingerprint fields (schema default). */
const FP_FIELDS = ["title", "category", "image_url", "price"];

let db: DrizzleDb;
let tenantId = "";
let projectId = "";
let adminCookie = "";
let queryId = "";

const RESULTS_CSV = `query,product_id,title,category,image_url,price,rank
coffee maker,cf-p1,Coffee Maker 2000,kitchen,http://img/cf-p1.jpg,299,1
coffee maker,cf-p2,Tea Pot,kitchen,http://img/cf-p2.jpg,128.50,2
`;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function api(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

function createRound(body: unknown): Promise<Response> {
  return api(`/api/projects/${projectId}/rounds`, {
    method: "POST",
    cookie: adminCookie,
    body: JSON.stringify(body),
  });
}

function importResults(roundId: string, content: string = RESULTS_CSV): Promise<Response> {
  return api(`/api/rounds/${roundId}/import-results`, {
    method: "POST",
    cookie: adminCookie,
    body: JSON.stringify({ format: "csv", content }),
  });
}

async function makeLlmConfig(
  overrides: Partial<typeof llmConfigs.$inferInsert> = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id,
    projectId,
    name: "judge",
    provider: "openai_compatible",
    endpoint: "https://llm.example.com/v1",
    model: "gpt-test",
    promptTemplate: "tpl",
    promptVersion: 1,
    ...overrides,
  });
  return id;
}

async function makeCookie(role: MembershipRole): Promise<string> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email: `${userId}@example.com`,
    name: role,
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

function roundPairs(roundId: string) {
  return db.select().from(pairs).where(eq(pairs.roundId, roundId));
}

function roundJobs(roundId: string) {
  return db.select().from(llmJobs).where(eq(llmJobs.roundId, roundId));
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
    body: JSON.stringify({ name: "llm-enqueue-target" }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { id: string }).id;

  queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "coffee maker",
    hash: queryHash("coffee maker"),
  });
});

afterEach(() => {
  setConsumerFetchImpl(null);
});

// ---------------------------------------------------------------------------
// judging modes at round creation + import
// ---------------------------------------------------------------------------

describe("round judging modes", () => {
  it("human_llm: import persists hvr=1 and enqueues one job per pending pair with a prompt_version snapshot", async () => {
    const cid = await makeLlmConfig({ promptVersion: 3 });
    const res = await createRound({
      name: "HL Round",
      judging: { mode: "human_llm", llm_config_ids: [cid] },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      round: { id: string; judging: unknown };
    };
    expect(body.round.judging).toEqual({
      mode: "human_llm",
      llm_config_ids: [cid],
    });
    const roundId = body.round.id;

    const imported = await importResults(roundId);
    expect(imported.status).toBe(201);

    const roundPairRows = await roundPairs(roundId);
    expect(roundPairRows).toHaveLength(2);
    for (const pair of roundPairRows) {
      expect(pair.status).toBe("pending");
      expect(pair.humanVotesRequired).toBe(1);
    }

    const jobs = await roundJobs(roundId);
    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((j) => j.pairId))).toEqual(
      new Set(roundPairRows.map((p) => p.id)),
    );
    for (const job of jobs) {
      expect(job).toMatchObject({
        roundId,
        llmConfigId: cid,
        status: "pending",
        attempts: 0,
        error: null,
        promptVersion: 3,
        model: "gpt-test",
        promptTemplate: "tpl",
      });
    }

    // Re-running the hook is a no-op: every (pair, config) job already exists.
    const again = await enqueueLlmJobs(
      db,
      servicesFor(env as Env).queues.llmAnnotate,
      roundId,
    );
    expect(again).toBe(0);
    expect(await roundJobs(roundId)).toHaveLength(2);
  });

  it("llm_panel: import persists hvr=0 and enqueues one job per pair per config", async () => {
    const cidA = await makeLlmConfig({ name: "model-a" });
    const cidB = await makeLlmConfig({ name: "model-b", promptVersion: 2 });
    const res = await createRound({
      name: "Panel Round",
      judging: { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
    });
    expect(res.status).toBe(201);
    const roundId = ((await res.json()) as { round: { id: string } }).round.id;

    const imported = await importResults(roundId);
    expect(imported.status).toBe(201);

    const roundPairRows = await roundPairs(roundId);
    expect(roundPairRows).toHaveLength(2);
    for (const pair of roundPairRows) {
      expect(pair.status).toBe("pending");
      expect(pair.humanVotesRequired).toBe(0);
    }

    const jobs = await roundJobs(roundId);
    expect(jobs).toHaveLength(4);
    for (const pair of roundPairRows) {
      const pairJobs = jobs.filter((j) => j.pairId === pair.id);
      expect(new Set(pairJobs.map((j) => j.llmConfigId))).toEqual(
        new Set([cidA, cidB]),
      );
      expect(pairJobs.find((j) => j.llmConfigId === cidB)?.promptVersion).toBe(2);
    }
  });

  it("human (default): hvr=2, zero jobs, judging read back on create and list", async () => {
    const res = await createRound({ name: "Human Round" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      round: { id: string; judging: unknown };
    };
    expect(body.round.judging).toEqual({ mode: "human", llm_config_ids: [] });
    const roundId = body.round.id;

    const imported = await importResults(roundId);
    expect(imported.status).toBe(201);

    const roundPairRows = await roundPairs(roundId);
    expect(roundPairRows).toHaveLength(2);
    for (const pair of roundPairRows) {
      expect(pair.humanVotesRequired).toBe(2);
    }
    expect(await roundJobs(roundId)).toHaveLength(0);

    const list = await api(`/api/projects/${projectId}/rounds`, {
      cookie: adminCookie,
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      rounds: Array<{ id: string; judging: unknown }>;
    };
    const listed = listBody.rounds.find((r) => r.id === roundId);
    expect(listed?.judging).toEqual({ mode: "human", llm_config_ids: [] });
  });

  it("rater and arbitrator round reads omit judging metadata and llm progress", async () => {
    const cidA = await makeLlmConfig({ name: "blind-model-a" });
    const cidB = await makeLlmConfig({ name: "blind-model-b" });
    const created = await createRound({
      name: "Blind LLM Round",
      judging: { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
    });
    expect(created.status).toBe(201);
    const roundId = ((await created.json()) as { round: { id: string } }).round.id;
    expect((await importResults(roundId)).status).toBe(201);

    for (const role of ["rater", "arbitrator"] as const) {
      const cookie = await makeCookie(role);
      for (const path of [
        `/api/projects/${projectId}/rounds`,
        `/api/rounds/${roundId}/progress`,
      ]) {
        const response = await api(path, { cookie });
        expect(response.status).toBe(200);
        const body = await response.json();
        const keys = new Set<string>();
        collectKeys(body, keys);
        expect(keys.has("judging")).toBe(false);
        expect(keys.has("llm_config_ids")).toBe(false);
        expect(keys.has("llm")).toBe(false);
      }
    }

    // Management roles keep the full round DTO and LLM job progress.
    const pmCookie = await makeCookie("project_manager");
    const list = await api(`/api/projects/${projectId}/rounds`, {
      cookie: pmCookie,
    });
    const listBody = (await list.json()) as {
      rounds: Array<{ id: string; judging?: unknown }>;
    };
    expect(listBody.rounds.find((round) => round.id === roundId)?.judging).toEqual({
      mode: "llm_panel",
      llm_config_ids: [cidA, cidB],
    });
    const progress = await api(`/api/rounds/${roundId}/progress`, {
      cookie: pmCookie,
    });
    expect(progress.status).toBe(200);
    const progressBody = (await progress.json()) as {
      status: string;
      total: number;
      llm?: unknown;
    };
    expect(progressBody).toMatchObject({ status: "draft", total: 2 });
    expect(progressBody.llm).toBeDefined();
  });

  it("reused and invalidated pairs get no jobs; only fresh pending pairs do", async () => {
    // Active labels: rp-same matches the imported snapshot (→ reused),
    // rp-stale does not (→ invalidated); rp-fresh has no label at all.
    const sameFingerprint = await productFingerprint(FP_FIELDS, {
      title: "Reused Product",
      category: "kitchen",
      image_url: "http://img/rp-same.jpg",
      price: "10",
      attrs: null,
      product_id: "rp-same",
    });
    await db.insert(goldLabels).values([
      {
        id: crypto.randomUUID(),
        projectId,
        queryId,
        productId: "rp-same",
        grade: 3,
        fingerprint: sameFingerprint,
        version: 1,
        source: "human",
        active: 1,
      },
      {
        id: crypto.randomUUID(),
        projectId,
        queryId,
        productId: "rp-stale",
        grade: 2,
        fingerprint: "stale-fingerprint",
        version: 1,
        source: "human",
        active: 1,
      },
    ]);

    const cid = await makeLlmConfig();
    const res = await createRound({
      name: "Reuse Round",
      judging: { mode: "human_llm", llm_config_ids: [cid] },
    });
    expect(res.status).toBe(201);
    const roundId = ((await res.json()) as { round: { id: string } }).round.id;

    const csv = `query,product_id,title,category,image_url,price,rank
coffee maker,rp-same,Reused Product,kitchen,http://img/rp-same.jpg,10,1
coffee maker,rp-stale,Stale Product,kitchen,http://img/rp-stale.jpg,20,2
coffee maker,rp-fresh,Fresh Product,kitchen,http://img/rp-fresh.jpg,30,3
`;
    const imported = await importResults(roundId, csv);
    expect(imported.status).toBe(201);

    const roundPairRows = await roundPairs(roundId);
    const byProduct = new Map(roundPairRows.map((p) => [p.productId, p]));
    expect(byProduct.get("rp-same")).toMatchObject({
      status: "finalized",
      reuseFlag: 1,
    });
    expect(byProduct.get("rp-stale")).toMatchObject({ status: "invalidated" });
    expect(byProduct.get("rp-fresh")).toMatchObject({
      status: "pending",
      humanVotesRequired: 1,
    });

    const jobs = await roundJobs(roundId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].pairId).toBe(byProduct.get("rp-fresh")!.id);
    expect(jobs[0].llmConfigId).toBe(cid);
  });

  it("rejects invalid judging configs with 400 invalid_llm_config and persists nothing", async () => {
    const cid = await makeLlmConfig();
    const disabled = await makeLlmConfig({ enabled: 0 });
    const otherProjectId = crypto.randomUUID();
    await db.insert(projects).values({
      id: otherProjectId,
      tenantId,
      name: "Other Project",
    });
    const foreign = await makeLlmConfig({ projectId: otherProjectId });

    const cases: Array<Record<string, unknown>> = [
      { mode: "human_llm", llm_config_ids: [foreign] }, // another project's
      { mode: "human_llm", llm_config_ids: [disabled] }, // disabled
      { mode: "human_llm", llm_config_ids: [crypto.randomUUID()] }, // unknown
      { mode: "human_llm", llm_config_ids: [] }, // wrong count
      { mode: "human_llm", llm_config_ids: [cid, cid] }, // wrong count
      { mode: "llm_panel", llm_config_ids: [cid] }, // wrong count
      { mode: "llm_panel", llm_config_ids: [cid, cid] }, // not distinct
      { mode: "human", llm_config_ids: [cid] }, // human takes no ids
    ];
    for (const judging of cases) {
      const res = await createRound({ name: "Bad Round", judging });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_llm_config" });
    }

    const rounds = await db
      .select({ name: evalRounds.name })
      .from(evalRounds)
      .where(eq(evalRounds.projectId, projectId));
    expect(rounds.some((r) => r.name === "Bad Round")).toBe(false);
  });

  it("rejudge returns the pair to pending and enqueues its LLM job", async () => {
    // rj-stale mismatches its active label → invalidated at import time.
    await db.insert(goldLabels).values({
      id: crypto.randomUUID(),
      projectId,
      queryId,
      productId: "rj-stale",
      grade: 2,
      fingerprint: "stale-fingerprint",
      version: 1,
      source: "human",
      active: 1,
    });
    const cid = await makeLlmConfig({ promptVersion: 2 });
    const res = await createRound({
      name: "Rejudge Round",
      judging: { mode: "human_llm", llm_config_ids: [cid] },
    });
    expect(res.status).toBe(201);
    const roundId = ((await res.json()) as { round: { id: string } }).round.id;

    const csv = `query,product_id,title,category,image_url,price,rank
coffee maker,rj-stale,Rejudge Product,kitchen,http://img/rj-stale.jpg,40,1
`;
    const imported = await importResults(roundId, csv);
    expect(imported.status).toBe(201);
    const [pair] = await roundPairs(roundId);
    expect(pair.status).toBe("invalidated");
    expect(await roundJobs(roundId)).toHaveLength(0);

    const resolve = await api(`/api/rounds/${roundId}/invalidations/resolve`, {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ pair_ids: [pair.id], action: "rejudge" }),
    });
    expect(resolve.status).toBe(200);
    expect(await resolve.json()).toEqual({ resolved: 1, skipped: 0 });

    const [after] = await roundPairs(roundId);
    expect(after).toMatchObject({
      status: "pending",
      skipReuseDetection: 1,
      humanVotesRequired: 1,
    });
    const jobs = await roundJobs(roundId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      pairId: pair.id,
      llmConfigId: cid,
      status: "pending",
      promptVersion: 2,
    });
  });

  it("returns 0 without error when the LLM_ANNOTATE binding is missing", async () => {
    const cid = await makeLlmConfig();
    // A human_llm round with two pending pairs, seeded directly so no queue
    // message is involved.
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "No Queue Round",
      config: JSON.stringify({
        judging: { mode: "human_llm", llm_config_ids: [cid] },
      }),
    });
    for (const productId of ["nq-p1", "nq-p2"]) {
      const snapshotId = crypto.randomUUID();
      await db.insert(productSnapshots).values({
        id: snapshotId,
        projectId,
        productId,
        title: "No Queue Product",
        fingerprint: `fp-${productId}`,
        roundId,
      });
      await db.insert(pairs).values({
        id: crypto.randomUUID(),
        roundId,
        queryId,
        productId,
        snapshotId,
        rank: 1,
        humanVotesRequired: 1,
      });
    }

    const enqueued = await enqueueLlmJobs(db, undefined, roundId);
    expect(enqueued).toBe(0);
    expect(await roundJobs(roundId)).toHaveLength(0);

    // With the binding present the same call enqueues both jobs.
    const withQueue = await enqueueLlmJobs(
      db,
      servicesFor(env as Env).queues.llmAnnotate,
      roundId,
    );
    expect(withQueue).toBe(2);
    expect(await roundJobs(roundId)).toHaveLength(2);
  });

  it("search-source round: the fetch consumer enqueues jobs when the round finalizes", async () => {
    const sourceId = crypto.randomUUID();
    await db.insert(searchSources).values({
      id: sourceId,
      projectId,
      name: "src",
      type: "generic",
      endpoint: "https://search.example.com",
      authConfig: JSON.stringify({ type: "none", name: "", value: "" }),
      requestTpl: JSON.stringify({
        method: "GET",
        path: "/search",
        headers: {},
        query_params: { q: "{{query}}", size: "{{size}}" },
      }),
      responseMap: JSON.stringify({
        items: "$.items",
        fields: {
          product_id: "$.id",
          title: "$.title",
          category: "$.category",
          image_url: "$.image",
          price: "$.price",
        },
      }),
    });
    const cid = await makeLlmConfig({ promptVersion: 4 });
    // The real queue binding dispatches to the real fetch consumer; only the
    // network is stubbed (same seam as the rounds search-source tests).
    setConsumerFetchImpl(
      async () =>
        new Response(
          JSON.stringify({
            items: [
              { id: "ss-p1", title: "Fetched One", category: "kitchen" },
              { id: "ss-p2", title: "Fetched Two", category: "kitchen" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    const res = await createRound({
      name: "Search LLM Round",
      search_source_id: sourceId,
      judging: { mode: "human_llm", llm_config_ids: [cid] },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      round: { id: string; status: string; judging: unknown };
    };
    expect(body.round.status).toBe("collecting");
    expect(body.round.judging).toEqual({
      mode: "human_llm",
      llm_config_ids: [cid],
    });
    const roundId = body.round.id;

    // Wait until the fetch consumer resolved every job and released the
    // round from collecting to draft (the enqueue hook runs in between).
    await waitFor(async () => {
      const rows = await db
        .select({ status: evalRounds.status })
        .from(evalRounds)
        .where(eq(evalRounds.id, roundId));
      return rows[0]?.status === "draft";
    });

    const roundPairRows = await roundPairs(roundId);
    expect(roundPairRows).toHaveLength(2);
    for (const pair of roundPairRows) {
      expect(pair.status).toBe("pending");
      expect(pair.humanVotesRequired).toBe(1);
    }
    const jobs = await roundJobs(roundId);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job).toMatchObject({
        llmConfigId: cid,
        status: "pending",
        promptVersion: 4,
      });
    }
  });
});

describe("parseRoundJudging", () => {
  it("parses a complete llm_cascade routing", () => {
    const routing: typeof DEFAULT_CASCADE_ROUTING = {
      confidence_threshold: 0.75,
      audit_ratio: 0.2,
      confidence_trigger: false,
      new_category_ratio: 0.5,
      slice_categories: ["sports", "kitchen"],
    };
    const config = JSON.stringify({
      judging: {
        mode: "llm_cascade",
        llm_config_ids: ["a", "b"],
        routing,
      },
    });
    expect(parseRoundJudging(config)).toEqual({
      mode: "llm_cascade",
      llm_config_ids: ["a", "b"],
      routing,
    });
  });

  it("fills DEFAULT_CASCADE_ROUTING when llm_cascade routing is missing", () => {
    const config = JSON.stringify({
      judging: { mode: "llm_cascade", llm_config_ids: ["a", "b"] },
    });
    expect(parseRoundJudging(config)).toEqual({
      mode: "llm_cascade",
      llm_config_ids: ["a", "b"],
      routing: DEFAULT_CASCADE_ROUTING,
    });
  });

  it("falls back each out-of-range routing field to its default", () => {
    const config = JSON.stringify({
      judging: {
        mode: "llm_cascade",
        llm_config_ids: ["a", "b"],
        routing: {
          confidence_threshold: 0,
          audit_ratio: -0.1,
          confidence_trigger: "yes",
          new_category_ratio: 1.5,
          slice_categories: Array.from({ length: 51 }, (_, i) => `c${i}`),
        },
      },
    });
    expect(parseRoundJudging(config)).toEqual({
      mode: "llm_cascade",
      llm_config_ids: ["a", "b"],
      routing: DEFAULT_CASCADE_ROUTING,
    });
  });

  it("falls back partial invalid routing fields individually", () => {
    const config = JSON.stringify({
      judging: {
        mode: "llm_cascade",
        llm_config_ids: ["a", "b"],
        routing: {
          confidence_threshold: 0.9,
          audit_ratio: 0.25,
          confidence_trigger: "not-a-boolean",
          new_category_ratio: 0.3,
          slice_categories: ["valid"],
        },
      },
    });
    expect(parseRoundJudging(config)).toEqual({
      mode: "llm_cascade",
      llm_config_ids: ["a", "b"],
      routing: {
        confidence_threshold: 0.9,
        audit_ratio: 0.25,
        confidence_trigger: DEFAULT_CASCADE_ROUTING.confidence_trigger,
        new_category_ratio: 0.3,
        slice_categories: ["valid"],
      },
    });
  });

  it("returns DEFAULT_CASCADE_ROUTING for non-cascade modes regardless of stored routing", () => {
    const config = JSON.stringify({
      judging: {
        mode: "llm_panel",
        llm_config_ids: ["a", "b"],
        routing: {
          confidence_threshold: 0.2,
          audit_ratio: 0.99,
        },
      },
    });
    expect(parseRoundJudging(config)).toEqual({
      mode: "llm_panel",
      llm_config_ids: ["a", "b"],
      routing: DEFAULT_CASCADE_ROUTING,
    });
  });

  it("treats legacy rounds with no judging key as human with default routing", () => {
    expect(parseRoundJudging("{}")).toEqual({
      mode: "human",
      llm_config_ids: [],
      routing: DEFAULT_CASCADE_ROUTING,
    });
    expect(parseRoundJudging(JSON.stringify({ top_n: 20 }))).toEqual({
      mode: "human",
      llm_config_ids: [],
      routing: DEFAULT_CASCADE_ROUTING,
    });
  });
});

describe("llm_cascade enqueue", () => {
  it("creates one job per pending pair using only the primary config", async () => {
    const primary = await makeLlmConfig({ name: "primary", promptVersion: 5 });
    const secondary = await makeLlmConfig({
      name: "secondary",
      promptVersion: 6,
    });
    const res = await createRound({
      name: "Cascade Round",
      judging: {
        mode: "llm_cascade",
        llm_config_ids: [primary, secondary],
        routing: { confidence_threshold: 0.85 },
      },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      round: { id: string; judging: unknown };
    };
    expect(body.round.judging).toMatchObject({
      mode: "llm_cascade",
      llm_config_ids: [primary, secondary],
      routing: { confidence_threshold: 0.85 },
    });
    const roundId = body.round.id;

    const imported = await importResults(roundId);
    expect(imported.status).toBe(201);

    const roundPairRows = await roundPairs(roundId);
    expect(roundPairRows).toHaveLength(2);
    for (const pair of roundPairRows) {
      expect(pair.status).toBe("pending");
      expect(pair.humanVotesRequired).toBe(0);
    }

    const jobs = await roundJobs(roundId);
    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((j) => j.llmConfigId))).toEqual(
      new Set([primary]),
    );
    for (const job of jobs) {
      expect(job).toMatchObject({
        roundId,
        llmConfigId: primary,
        status: "pending",
        promptVersion: 5,
        model: "gpt-test",
        promptTemplate: "tpl",
      });
    }

    // Re-running the hook is a no-op: every (pair, primary) job already exists.
    const again = await enqueueLlmJobs(
      db,
      servicesFor(env as Env).queues.llmAnnotate,
      roundId,
    );
    expect(again).toBe(0);
    expect(await roundJobs(roundId)).toHaveLength(2);
  });

  it("returns 0 when the primary config is disabled or missing", async () => {
    const enabled = await makeLlmConfig({ name: "enabled" });
    const disabled = await makeLlmConfig({ name: "disabled", enabled: 0 });
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "Cascade Disabled Round",
      config: JSON.stringify({
        judging: {
          mode: "llm_cascade",
          llm_config_ids: [disabled, enabled],
        },
      }),
    });
    for (const productId of ["cd-p1", "cd-p2"]) {
      const snapshotId = crypto.randomUUID();
      await db.insert(productSnapshots).values({
        id: snapshotId,
        projectId,
        productId,
        title: "Cascade Disabled Product",
        fingerprint: `fp-${productId}`,
        roundId,
      });
      await db.insert(pairs).values({
        id: crypto.randomUUID(),
        roundId,
        queryId,
        productId,
        snapshotId,
        rank: 1,
        humanVotesRequired: 0,
      });
    }

    const enqueued = await enqueueLlmJobs(
      db,
      servicesFor(env as Env).queues.llmAnnotate,
      roundId,
    );
    expect(enqueued).toBe(0);
    expect(await roundJobs(roundId)).toHaveLength(0);
  });

  it("keeps llm_panel behavior unchanged (two jobs per pair)", async () => {
    const cidA = await makeLlmConfig({ name: "panel-a" });
    const cidB = await makeLlmConfig({ name: "panel-b" });
    const res = await createRound({
      name: "Panel Unchanged Round",
      judging: { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
    });
    expect(res.status).toBe(201);
    const roundId = ((await res.json()) as { round: { id: string } }).round.id;

    const imported = await importResults(roundId);
    expect(imported.status).toBe(201);

    const jobs = await roundJobs(roundId);
    expect(jobs).toHaveLength(4);
    expect(new Set(jobs.map((j) => j.llmConfigId))).toEqual(
      new Set([cidA, cidB]),
    );
  });
});
