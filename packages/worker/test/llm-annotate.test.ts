/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { encryptCredential } from "@queryjudge/core/crypto/credentials";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  assignments,
  evalRounds,
  goldLabels,
  judgments,
  llmCalibrationRuns,
  llmCascadeRoutings,
  llmConfigs,
  llmJobs,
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
import { queryHash } from "@queryjudge/core/judging/fingerprint";
import {
  handleLlmBatch,
  setLlmFetchImpl,
  type LlmBatch,
  type LlmMessageBody,
} from "@queryjudge/core/llm/annotate-consumer";
import {
  enqueueLlmJobs,
  type CascadeRouting,
} from "@queryjudge/core/llm/enqueue";
import type { JobQueue, Services } from "@queryjudge/core/runtime/services";
import { makeQualifiedRater, servicesFor } from "./helpers";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      CREDENTIAL_KEY?: string;
      LLM_ANNOTATE?: Queue;
      AI?: Ai;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";
const HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

let db: DrizzleDb;
let tenantId = "";
let adminCookie = "";

// ---------------------------------------------------------------------------
// seeding helpers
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

/** Creates a project (under the admin's tenant) plus one query. Every test
 *  uses its own project so gold labels, arbitration queues, and pairs never
 *  leak across tests. */
async function seedProject(): Promise<{ projectId: string; queryId: string }> {
  const res = await api("/api/projects", {
    method: "POST",
    cookie: adminCookie,
    body: JSON.stringify({ name: `P-${crypto.randomUUID()}` }),
  });
  expect(res.status).toBe(201);
  const projectId = ((await res.json()) as { id: string }).id;
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "coffee maker",
    hash: queryHash("coffee maker"),
  });
  return { projectId, queryId };
}

async function makeLlmConfig(
  projectId: string,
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
    promptTemplate: "查询：{{query}} 商品：{{title}} 评分：{{grading}}",
    promptVersion: 1,
    ...overrides,
  });
  return id;
}

/** Creates a round with the given judging config and imports the products
 *  (one pair per product, all under the project's single query). */
async function createRoundWithImport(
  projectId: string,
  judging: { mode: string; llm_config_ids: string[] },
  products: Array<[string, string]>,
): Promise<string> {
  const res = await api(`/api/projects/${projectId}/rounds`, {
    method: "POST",
    cookie: adminCookie,
    body: JSON.stringify({ name: `R-${crypto.randomUUID()}`, judging }),
  });
  expect(res.status).toBe(201);
  const roundId = ((await res.json()) as { round: { id: string } }).round.id;
  const lines = products.map(
    ([pid, title], i) =>
      `coffee maker,${pid},${title},kitchen,http://img/${pid}.jpg,10,${i + 1}`,
  );
  const imported = await api(`/api/rounds/${roundId}/import-results`, {
    method: "POST",
    cookie: adminCookie,
    body: JSON.stringify({
      format: "csv",
      content: `query,product_id,title,category,image_url,price,rank\n${lines.join("\n")}\n`,
    }),
  });
  expect(imported.status).toBe(201);
  return roundId;
}

/** Directly seeds a round + pair + llm_job (no queue messages) for the
 *  deterministic consumer tests. */
async function seedPairJob(
  opts: {
    config?: Partial<typeof llmConfigs.$inferInsert>;
    pairStatus?: (typeof pairs.$inferSelect)["status"];
    jobStatus?: "pending" | "success" | "failed";
    jobAttempts?: number;
  } = {},
): Promise<{
  projectId: string;
  queryId: string;
  roundId: string;
  pairId: string;
  jobId: string;
  configId: string;
  productId: string;
}> {
  const { projectId, queryId } = await seedProject();
  const configId = await makeLlmConfig(projectId, opts.config);
  const [config] = await db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.id, configId));
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId,
    projectId,
    name: "direct-round",
    status: "rating",
    config: JSON.stringify({
      judging: { mode: "human_llm", llm_config_ids: [configId] },
    }),
  });
  const productId = `dp-${crypto.randomUUID()}`;
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: "Direct Product",
    category: "kitchen",
    fingerprint: `fp-${productId}`,
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId,
    snapshotId,
    rank: 1,
    status: opts.pairStatus ?? "pending",
    humanVotesRequired: 1,
  });
  const jobId = crypto.randomUUID();
  await db.insert(llmJobs).values({
    id: jobId,
    roundId,
    pairId,
    llmConfigId: configId,
    status: opts.jobStatus ?? "pending",
    attempts: opts.jobAttempts ?? 0,
    promptVersion: config.promptVersion,
    model: config.model,
    promptTemplate: config.promptTemplate,
  });
  return { projectId, queryId, roundId, pairId, jobId, configId, productId };
}

async function seedCascadePairJob(
  opts: {
    primary?: Partial<typeof llmConfigs.$inferInsert>;
    secondary?: Partial<typeof llmConfigs.$inferInsert>;
    routing?: Partial<CascadeRouting>;
    category?: string;
  } = {},
) {
  const seed = await seedPairJob({ config: opts.primary });
  const secondaryConfigId = await makeLlmConfig(seed.projectId, {
    name: "secondary",
    model: "secondary-model",
    ...opts.secondary,
  });
  const routing: CascadeRouting = {
    confidence_threshold: 0.8,
    audit_ratio: 0,
    confidence_trigger: true,
    new_category_ratio: 0,
    slice_categories: [],
    ...opts.routing,
  };
  await db
    .update(evalRounds)
    .set({
      config: JSON.stringify({
        judging: {
          mode: "llm_cascade",
          llm_config_ids: [seed.configId, secondaryConfigId],
          routing,
        },
      }),
    })
    .where(eq(evalRounds.id, seed.roundId));
  await db
    .update(pairs)
    .set({ humanVotesRequired: 0 })
    .where(eq(pairs.id, seed.pairId));
  if (opts.category !== undefined) {
    await db
      .update(productSnapshots)
      .set({ category: opts.category })
      .where(
        and(
          eq(productSnapshots.roundId, seed.roundId),
          eq(productSnapshots.productId, seed.productId),
        ),
      );
  }
  return { ...seed, secondaryConfigId };
}

async function seedPassingConfidenceGate(seed: {
  projectId: string;
  configId: string;
}) {
  const [config] = await db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.id, seed.configId));
  await db.insert(llmCalibrationRuns).values({
    id: crypto.randomUUID(),
    projectId: seed.projectId,
    llmConfigId: seed.configId,
    status: "done",
    promptVersion: config.promptVersion,
    model: config.model,
    promptTemplate: config.promptTemplate,
    confidenceGate: 1,
  });
}

/** Adds one more pair + pending llm_job row to an existing seeded round. No
 *  queue message is sent — the job exists only as a row, which is exactly
 *  the stranded-sendBatch shape the stale-pending sweep must rescue. */
async function addPairJob(seed: {
  projectId: string;
  queryId: string;
  roundId: string;
  configId: string;
}): Promise<{ pairId: string; jobId: string }> {
  const productId = `dp-${crypto.randomUUID()}`;
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId: seed.projectId,
    productId,
    title: "Extra Product",
    category: "kitchen",
    fingerprint: `fp-${productId}`,
    roundId: seed.roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId: seed.roundId,
    queryId: seed.queryId,
    productId,
    snapshotId,
    rank: 2,
    status: "pending",
    humanVotesRequired: 1,
  });
  const jobId = crypto.randomUUID();
  await db.insert(llmJobs).values({
    id: jobId,
    roundId: seed.roundId,
    pairId,
    llmConfigId: seed.configId,
    status: "pending",
    attempts: 0,
    promptVersion: 1,
  });
  return { pairId, jobId };
}

async function makeCookie(
  role: MembershipRole,
  forTenant: string = tenantId,
): Promise<{ cookie: string; userId: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email: `${userId}@example.com`,
    name: "U",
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

async function seedAssignment(pairId: string, userId: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(assignments).values({ id, pairId, userId, seq: 1 });
  return id;
}

// ---------------------------------------------------------------------------
// assertions helpers
// ---------------------------------------------------------------------------

function roundPairs(roundId: string) {
  return db.select().from(pairs).where(eq(pairs.roundId, roundId));
}

async function pairStatus(pairId: string): Promise<string> {
  const rows = await db
    .select({ status: pairs.status })
    .from(pairs)
    .where(eq(pairs.id, pairId));
  return rows[0]?.status;
}

function votesOf(pairId: string) {
  return db.select().from(judgments).where(eq(judgments.pairId, pairId));
}

async function jobOf(jobId: string) {
  const rows = await db.select().from(llmJobs).where(eq(llmJobs.id, jobId));
  return rows[0];
}

function jobsOf(roundId: string) {
  return db.select().from(llmJobs).where(eq(llmJobs.roundId, roundId));
}

function routingOf(pairId: string) {
  return db
    .select()
    .from(llmCascadeRoutings)
    .where(eq(llmCascadeRoutings.pairId, pairId));
}

function activeLabels(projectId: string, queryId: string, productId: string) {
  return db
    .select()
    .from(goldLabels)
    .where(
      and(
        eq(goldLabels.projectId, projectId),
        eq(goldLabels.queryId, queryId),
        eq(goldLabels.productId, productId),
        eq(goldLabels.active, 1),
      ),
    );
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

// ---------------------------------------------------------------------------
// mock batch / llm fetch stub
// ---------------------------------------------------------------------------

function messageLabel(body: LlmMessageBody): string {
  if (body.kind === "pair") return body.job_id;
  if (body.kind === "golden") return body.golden_task_id;
  return "unknown";
}

function mockBatch(bodies: LlmMessageBody[]) {
  const acked: string[] = [];
  const retried: string[] = [];
  const batch: LlmBatch = {
    messages: bodies.map((body) => ({
      body,
      ack: () => acked.push(messageLabel(body)),
      retry: () => retried.push(messageLabel(body)),
    })),
  };
  return { batch, acked, retried };
}

function capturingQueue() {
  const outbound: LlmMessageBody[] = [];
  const queue = {
    sendBatch: async (messages: Iterable<{ body: LlmMessageBody }>) => {
      for (const message of messages) outbound.push(message.body);
    },
  } as unknown as JobQueue<LlmMessageBody>;
  return { queue, outbound };
}

/** Request services with test-specific ports (failing db / capturing queue). */
function servicesWith(overrides: {
  DB?: D1Database;
  llmAnnotate?: JobQueue<LlmMessageBody>;
} = {}): Services {
  const base = servicesFor({ ...env, ...overrides } as unknown as Env);
  return {
    ...base,
    queues:
      overrides.llmAnnotate === undefined
        ? base.queues
        : { ...base.queues, llmAnnotate: overrides.llmAnnotate },
  };
}

function dbWithInjectedFailure(shouldFail: (query: string) => boolean): D1Database {
  const target = env.DB;
  return new Proxy(target, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (query: string) => {
          if (shouldFail(query)) {
            throw new Error("D1_ERROR: injected transient failure");
          }
          return target.prepare(query);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function dbWithQueryLog(log: string[]): D1Database {
  const target = env.DB;
  return new Proxy(target, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (query: string) => {
          log.push(query);
          return target.prepare(query);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function pairMessage(seed: {
  roundId: string;
  pairId: string;
  configId: string;
  jobId: string;
}): LlmMessageBody {
  return {
    kind: "pair",
    round_id: seed.roundId,
    pair_id: seed.pairId,
    llm_config_id: seed.configId,
    job_id: seed.jobId,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface LlmCall {
  url: string;
  body: { model: string; messages: Array<{ role: string; content: string }> };
  headers: Record<string, string>;
}

/** Installs an LLM fetch stub. `handler` receives the parsed chat-completions
 *  request body and returns either the annotation (wrapped into a chat
 *  payload) or a raw Response for failure injection. */
function stubLlmFetch(
  handler: (
    body: LlmCall["body"],
  ) =>
    | { grade: number; reason: string; confidence?: number }
    | Response
    | Promise<
        { grade: number; reason: string; confidence?: number } | Response
      >,
): { calls: LlmCall[] } {
  const calls: LlmCall[] = [];
  setLlmFetchImpl(async (input, init) => {
    const body = JSON.parse(String(init?.body)) as LlmCall["body"];
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(input), body, headers });
    const out = await handler(body);
    if (out instanceof Response) return out;
    return jsonResponse({
      choices: [{ message: { content: JSON.stringify(out) } }],
    });
  });
  return { calls };
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  env.CREDENTIAL_KEY = HEX_KEY;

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
});

afterEach(() => {
  setLlmFetchImpl(null);
  env.CREDENTIAL_KEY = HEX_KEY;
  delete env.AI;
});

// ---------------------------------------------------------------------------
// end-to-end: real queue dispatch (miniflare flushes ~1s after enqueue)
// ---------------------------------------------------------------------------

describe("llm-annotate consumer (real queue)", () => {
  it("human_llm round: pending pairs receive llm votes through the real queue", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "部分相关" }));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [
        ["e2e1-p1", "Product One"],
        ["e2e1-p2", "Product Two"],
      ],
    );

    await waitFor(async () => {
      const jobs = await jobsOf(roundId);
      return jobs.length === 2 && jobs.every((j) => j.status === "success");
    });

    const roundPairRows = await roundPairs(roundId);
    expect(roundPairRows).toHaveLength(2);
    for (const pair of roundPairRows) {
      // One llm vote in — the pair waits for its single human vote.
      expect(pair.status).toBe("rating");
      const votes = await votesOf(pair.id);
      expect(votes).toHaveLength(1);
      expect(votes[0]).toMatchObject({
        source: "llm",
        grade: 2,
        reason: "部分相关",
        llmConfigId: cid,
        assignmentId: null,
        judgeId: null,
      });
    }
    expect(calls).toHaveLength(2);
    // The rendered prompt carries the query and the product title.
    expect(calls[0].body.messages[0].content).toContain("coffee maker");
    expect(calls[0].url).toBe("https://llm.example.com/v1/chat/completions");
  });

  it("llm vote first, then an agreeing human submit finalizes gold source='human_llm'", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    stubLlmFetch(() => ({ grade: 3, reason: "完全相关" }));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [["e2e2-p1", "Product T2"]],
    );
    const [pair] = await roundPairs(roundId);

    await waitFor(async () => (await pairStatus(pair.id)) === "rating");

    const rater = await makeCookie("rater");
    const assignmentId = await seedAssignment(pair.id, rater.userId);
    const res = await api(`/api/tasks/${assignmentId}/submit`, {
      method: "POST",
      cookie: rater.cookie,
      body: JSON.stringify({ grade: 3 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "agreed" });

    expect(await pairStatus(pair.id)).toBe("finalized");
    const labels = await activeLabels(projectId, queryId, "e2e2-p1");
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 3, source: "human_llm" });
  });

  it("human submit first (recorded), then the arriving llm vote finalizes the pair", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    stubLlmFetch(() => ({ grade: 3, reason: "完全相关" }));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [["e2e3-p1", "Product T3"]],
    );
    const [pair] = await roundPairs(roundId);

    // The llm message flushes ~1s after enqueue; the human vote lands first.
    const rater = await makeCookie("rater");
    const assignmentId = await seedAssignment(pair.id, rater.userId);
    const res = await api(`/api/tasks/${assignmentId}/submit`, {
      method: "POST",
      cookie: rater.cookie,
      body: JSON.stringify({ grade: 3 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "recorded" });
    expect(await pairStatus(pair.id)).toBe("rating");

    await waitFor(async () => (await pairStatus(pair.id)) === "finalized");
    const labels = await activeLabels(projectId, queryId, "e2e3-p1");
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 3, source: "human_llm" });
    const votes = await votesOf(pair.id);
    expect(votes).toHaveLength(2);
    expect(new Set(votes.map((v) => v.source))).toEqual(
      new Set(["human", "llm"]),
    );
  });

  it("llm_panel: two agreeing llm votes finalize automatically with gold source='llm'", async () => {
    const { projectId, queryId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, { name: "model-a", model: "model-a" });
    const cidB = await makeLlmConfig(projectId, { name: "model-b", model: "model-b" });
    stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
      [["e2e4-p1", "Product T4"]],
    );
    const [pair] = await roundPairs(roundId);

    await waitFor(async () => (await pairStatus(pair.id)) === "finalized");

    const labels = await activeLabels(projectId, queryId, "e2e4-p1");
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 2, source: "llm" });
    const votes = await votesOf(pair.id);
    expect(votes).toHaveLength(2);
    expect(votes.every((v) => v.source === "llm")).toBe(true);
    expect(new Set(votes.map((v) => v.llmConfigId))).toEqual(
      new Set([cidA, cidB]),
    );
  });

  it("llm_panel: disagreeing llm votes arbitrate with two anonymous llm ballots", async () => {
    const { projectId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, { name: "model-a", model: "model-a" });
    const cidB = await makeLlmConfig(projectId, { name: "model-b", model: "model-b" });
    stubLlmFetch((body) =>
      body.model === "model-a"
        ? { grade: 1, reason: "边缘相关" }
        : { grade: 3, reason: "完全相关" },
    );
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
      [["e2e5-p1", "Product T5"]],
    );
    const [pair] = await roundPairs(roundId);

    await waitFor(async () => (await pairStatus(pair.id)) === "arbitration");

    const res = await api(`/api/projects/${projectId}/arbitration/next`, {
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      case: {
        pair_id: string;
        judgments: Array<Record<string, unknown>>;
      } | null;
    };
    expect(body.case?.pair_id).toBe(pair.id);
    expect(body.case?.judgments).toHaveLength(2);
    expect(body.case!.judgments.map((j) => j.grade).sort()).toEqual([1, 3]);
    // Blind ballots: A/B labels, no judge or assignment identifiers.
    expect(new Set(body.case!.judgments.map((j) => j.label))).toEqual(
      new Set(["A", "B"]),
    );
    for (const ballot of body.case!.judgments) {
      expect(Object.keys(ballot).sort()).toEqual(["grade", "label", "reason"]);
    }
  });

  it("llm_panel: pending LLM jobs never dispatch a human task", async () => {
    const { projectId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, { name: "model-a" });
    const cidB = await makeLlmConfig(projectId, { name: "model-b" });
    stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
      [["panel-dispatch-p1", "Panel Product"]],
    );
    const [pair] = await roundPairs(roundId);
    expect(pair.humanVotesRequired).toBe(0);
    const started = await api(`/api/rounds/${roundId}/start`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(started.status).toBe(200);
    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: `panel-dispatch-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });

    const next = await api(`/api/projects/${projectId}/tasks/next`, {
      cookie: rater.cookie,
    });
    expect(next.status).toBe(200);
    expect(await next.json()).toEqual({ task: null });
    await waitFor(async () => (await pairStatus(pair.id)) === "finalized");
  });

  it("disagreeing human and llm votes go to arbitration with one ballot each", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    stubLlmFetch(() => ({ grade: 3, reason: "完全相关" }));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [["e2e6-p1", "Product T6"]],
    );
    const [pair] = await roundPairs(roundId);

    await waitFor(async () => (await pairStatus(pair.id)) === "rating");

    const rater = await makeCookie("rater");
    const assignmentId = await seedAssignment(pair.id, rater.userId);
    const res = await api(`/api/tasks/${assignmentId}/submit`, {
      method: "POST",
      cookie: rater.cookie,
      body: JSON.stringify({ grade: 1, reason: "不相关" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "to_arbitration" });
    expect(await pairStatus(pair.id)).toBe("arbitration");

    const arb = await api(`/api/projects/${projectId}/arbitration/next`, {
      cookie: adminCookie,
    });
    expect(arb.status).toBe(200);
    const body = (await arb.json()) as {
      case: { pair_id: string; judgments: Array<{ grade: number }> } | null;
    };
    expect(body.case?.pair_id).toBe(pair.id);
    expect(body.case?.judgments.map((j) => j.grade).sort()).toEqual([1, 3]);
  });
});

// ---------------------------------------------------------------------------
// direct batch processing (deterministic)
// ---------------------------------------------------------------------------

describe("handleLlmBatch", () => {
  it("writes the llm vote and moves the pair to rating", async () => {
    const seed = await seedPairJob();
    const { calls } = stubLlmFetch(() => ({ grade: 3, reason: "完全相关" }));

    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.jobId]);
    expect(retried).toEqual([]);
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({ status: "success", attempts: 1, error: null });
    const votes = await votesOf(seed.pairId);
    expect(votes).toHaveLength(1);
    expect(votes[0]).toMatchObject({
      source: "llm",
      grade: 3,
      reason: "完全相关",
      llmConfigId: seed.configId,
      assignmentId: null,
      judgeId: null,
    });
    expect(await pairStatus(seed.pairId)).toBe("rating");
    expect(calls).toHaveLength(1);
    expect(calls[0].body.messages[0].content).toContain("coffee maker");
    expect(calls[0].body.messages[0].content).toContain("Direct Product");
  });

  it("is idempotent on message redelivery: exactly one llm vote", async () => {
    const seed = await seedPairJob();
    stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    const message = pairMessage(seed);

    await handleLlmBatch(servicesFor(env as Env), mockBatch([message]).batch);
    const second = mockBatch([message]);
    await handleLlmBatch(servicesFor(env as Env), second.batch);

    expect(second.acked).toEqual([seed.jobId]);
    expect(second.retried).toEqual([]);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    const job = await jobOf(seed.jobId);
    expect(job.attempts).toBe(1); // not incremented by the redelivery
  });

  it("marks a business error (HTTP 500) failed with attempts=1 and acks", async () => {
    const seed = await seedPairJob();
    stubLlmFetch(() => jsonResponse({ error: "boom" }, 500));

    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.jobId]);
    expect(retried).toEqual([]); // outcome lives on the job row; no redelivery
    const job = await jobOf(seed.jobId);
    expect(job.status).toBe("failed");
    expect(job.attempts).toBe(1);
    expect(job.error).toContain("HTTP 500");
    expect(await votesOf(seed.pairId)).toHaveLength(0);
    expect(await pairStatus(seed.pairId)).toBe("pending");
  });

  it("fails malformed provider confidence with invalid_response and writes no vote", async () => {
    for (const confidence of [1.5, "high" as unknown as number]) {
      const seed = await seedPairJob();
      stubLlmFetch(() => ({ grade: 2, reason: "bad confidence", confidence }));

      const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
      await handleLlmBatch(servicesFor(env as Env), batch);

      expect(acked).toEqual([seed.jobId]);
      expect(retried).toEqual([]);
      expect(await jobOf(seed.jobId)).toMatchObject({
        status: "failed",
        attempts: 1,
        // Provider classifies this as invalid_response; jobs persist its
        // credential-free human-readable message.
        error: "LLM confidence must be a number between 0 and 1",
      });
      expect(await votesOf(seed.pairId)).toHaveLength(0);
    }
  });

  it("fails the job llm_config_unavailable when the config is disabled", async () => {
    const seed = await seedPairJob({ config: { enabled: 0 } });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.jobId]);
    expect(retried).toEqual([]);
    expect(calls).toEqual([]); // the LLM is never called
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({
      status: "failed",
      attempts: 1,
      error: "llm_config_unavailable",
    });
  });

  it("marks the job success without an LLM call when the pair is already resolved", async () => {
    const seed = await seedPairJob({ pairStatus: "finalized" });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const { batch, acked } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.jobId]);
    expect(calls).toEqual([]);
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({ status: "success", attempts: 1, error: null });
    expect(await votesOf(seed.pairId)).toHaveLength(0);
  });

  it("permanently fails a pending job at the attempt cap without calling the LLM", async () => {
    const seed = await seedPairJob({ jobAttempts: 3 });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const { batch, acked } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.jobId]);
    expect(calls).toEqual([]);
    const job = await jobOf(seed.jobId);
    expect(job.status).toBe("failed");
    expect(job.attempts).toBe(3);
    expect(job.error).toContain("exhausted");
  });

  it("fails encryption_not_configured when CREDENTIAL_KEY is missing but the config has an api key", async () => {
    const seed = await seedPairJob({ config: { apiKey: "enc:v1:AAAA:BBBB" } });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    const envNoKey = { ...env, CREDENTIAL_KEY: undefined } as Env;

    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(envNoKey), batch);

    expect(acked).toEqual([seed.jobId]);
    expect(retried).toEqual([]);
    expect(calls).toEqual([]);
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({
      status: "failed",
      attempts: 1,
      error: "encryption_not_configured",
    });
  });

  it("decrypts the config api key and sends it as a Bearer header", async () => {
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(HEX_KEY.match(/.{2}/g)!.map((h) => parseInt(h, 16))),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
    const secret = "llm-secret-key-123";
    const seed = await seedPairJob({
      config: { apiKey: await encryptCredential(key, secret) },
    });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const { batch, acked } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.jobId]);
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({ status: "success", attempts: 1, error: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].headers["Authorization"]).toBe(`Bearer ${secret}`);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
  });

  it("uses the job's model and prompt snapshots after the live config is patched", async () => {
    const seed = await seedPairJob({
      config: {
        model: "snapshot-old-model",
        promptTemplate: "SNAPSHOT-OLD {{query}} {{title}}",
      },
    });
    // Replace the direct fixture job with one made by the real enqueue path,
    // using a capturing queue so PATCH happens before any consumption.
    await db.delete(llmJobs).where(eq(llmJobs.id, seed.jobId));
    const outbound: LlmMessageBody[] = [];
    const queue = {
      sendBatch: async (messages: Iterable<{ body: LlmMessageBody }>) => {
        for (const message of messages) outbound.push(message.body);
      },
    } as unknown as JobQueue<LlmMessageBody>;
    expect(
      await enqueueLlmJobs(db, queue, seed.roundId),
    ).toBe(1);
    expect(outbound).toHaveLength(1);
    const [enqueuedJob] = await jobsOf(seed.roundId);
    const patched = await api(
      `/api/projects/${seed.projectId}/llm-configs/${seed.configId}`,
      {
        method: "PATCH",
        cookie: adminCookie,
        body: JSON.stringify({
          model: "live-new-model",
          prompt_template: "LIVE-NEW {{query}} {{title}}",
        }),
      },
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      model: "live-new-model",
      prompt_template: "LIVE-NEW {{query}} {{title}}",
      prompt_version: 2,
    });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    await handleLlmBatch(servicesFor(env as Env), mockBatch(outbound).batch);

    expect(calls).toHaveLength(1);
    expect(calls[0].body.model).toBe("snapshot-old-model");
    expect(calls[0].body.messages[0].content).toContain("SNAPSHOT-OLD");
    expect(calls[0].body.messages[0].content).not.toContain("LIVE-NEW");
    expect(await jobOf(enqueuedJob.id)).toMatchObject({
      model: "snapshot-old-model",
      promptTemplate: "SNAPSHOT-OLD {{query}} {{title}}",
      promptVersion: 1,
    });
  });

  it("annotates workers_ai configs through the AI binding", async () => {
    const seed = await seedPairJob({
      config: { provider: "workers_ai", endpoint: null, model: "@cf/test/model" },
    });
    const aiCalls: Array<{ model: unknown; options: unknown }> = [];
    env.AI = {
      run: async (model: unknown, options: unknown) => {
        aiCalls.push({ model, options });
        return { response: '{"grade": 2, "reason": "相关"}' };
      },
    } as unknown as Ai;

    const { batch, acked } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesFor(env as Env), batch);

    expect(acked).toEqual([seed.jobId]);
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0].model).toBe("@cf/test/model");
    const votes = await votesOf(seed.pairId);
    expect(votes).toHaveLength(1);
    expect(votes[0]).toMatchObject({
      source: "llm",
      grade: 2,
      llmConfigId: seed.configId,
    });
  });

  it("acks messages for unknown jobs without side effects", async () => {
    const { batch, acked } = mockBatch([
      {
        kind: "pair",
        round_id: crypto.randomUUID(),
        pair_id: crypto.randomUUID(),
        llm_config_id: crypto.randomUUID(),
        job_id: crypto.randomUUID(),
      },
    ]);
    await handleLlmBatch(servicesFor(env as Env), batch);
    expect(acked).toHaveLength(1);
  });

  it("acks golden messages (Task 8) and unknown kinds with a warning", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { batch, acked } = mockBatch([
      {
        kind: "golden",
        run_id: crypto.randomUUID(),
        golden_task_id: crypto.randomUUID(),
      },
      { kind: "bogus" } as unknown as LlmMessageBody,
    ]);
    await handleLlmBatch(servicesFor(env as Env), batch);
    expect(acked).toHaveLength(2);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("retries a transient judgment INSERT failure without permanently failing the job", async () => {
    const seed = await seedPairJob();
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    const brokenDb = dbWithInjectedFailure((query) =>
      /INSERT INTO "judgments"/i.test(query),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesWith({ DB: brokenDb }), batch);

    expect(acked).toEqual([]);
    expect(retried).toEqual([seed.jobId]);
    expect(calls).toHaveLength(1);
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({ status: "pending", attempts: 0, error: null });
    expect(await votesOf(seed.pairId)).toHaveLength(0);
    expect(await pairStatus(seed.pairId)).toBe("pending");
    errorSpy.mockRestore();
  });

  it("retries post-vote resolution failures after preserving the vote and success job", async () => {
    const seed = await seedPairJob();
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    // This narrow SELECT is resolvePairVotes' initial status read; the
    // annotation context and job/config lookups use different statements.
    const brokenDb = dbWithInjectedFailure((query) =>
      /select "status" from "pairs"/i.test(query),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesWith({ DB: brokenDb }), batch);

    expect(acked).toEqual([]);
    expect(retried).toEqual([seed.jobId]);
    expect(calls).toHaveLength(1);
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({ status: "success", attempts: 1, error: null });
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect(await pairStatus(seed.pairId)).toBe("pending");
    errorSpy.mockRestore();
  });

  it("retries (not acks) the message on systemic D1 errors and leaves the job pending", async () => {
    const seed = await seedPairJob();
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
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

    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesWith({ DB: brokenDb }), batch);

    expect(acked).toEqual([]);
    expect(retried).toEqual([seed.jobId]);
    expect(errorSpy).toHaveBeenCalled();
    // The job row is untouched: not marked failed, no attempt recorded,
    // never called — recoverable by redelivery.
    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({ status: "pending", attempts: 0, error: null });
    expect(calls).toEqual([]);
    errorSpy.mockRestore();
  });
});

describe("llm_cascade consumer routing", () => {
  it("routes a gated low-confidence primary vote to the secondary and finalizes two agreeing votes", async () => {
    const seed = await seedCascadePairJob();
    await seedPassingConfidenceGate(seed);
    const { queue, outbound } = capturingQueue();
    const { calls } = stubLlmFetch((body) => ({
      grade: 2,
      reason: body.model === "secondary-model" ? "secondary" : "primary",
      confidence: body.model === "secondary-model" ? 0.9 : 0.2,
    }));

    const primary = mockBatch([pairMessage(seed)]);
    await handleLlmBatch(servicesWith({ llmAnnotate: queue }), primary.batch);

    expect(primary.acked).toEqual([seed.jobId]);
    expect(primary.retried).toEqual([]);
    expect(await jobOf(seed.jobId)).toMatchObject({ status: "success", attempts: 1 });
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect((await votesOf(seed.pairId))[0]).toMatchObject({
      grade: 2,
      confidence: 0.2,
      llmConfigId: seed.configId,
    });
    expect(await pairStatus(seed.pairId)).toBe("rating");
    expect(await routingOf(seed.pairId)).toHaveLength(1);
    expect((await routingOf(seed.pairId))[0]).toMatchObject({
      roundId: seed.roundId,
      decision: "escalate",
      triggers: JSON.stringify(["confidence"]),
      primaryConfidence: 0.2,
      note: null,
    });
    const jobsAfterPrimary = await jobsOf(seed.roundId);
    expect(jobsAfterPrimary).toHaveLength(2);
    const secondaryJob = jobsAfterPrimary.find(
      (job) => job.llmConfigId === seed.secondaryConfigId,
    );
    expect(secondaryJob).toMatchObject({
      status: "pending",
      pairId: seed.pairId,
      model: "secondary-model",
    });
    expect((await routingOf(seed.pairId))[0].secondaryJobId).toBe(secondaryJob!.id);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      kind: "pair",
      pair_id: seed.pairId,
      llm_config_id: seed.secondaryConfigId,
      job_id: secondaryJob!.id,
    });

    const secondary = mockBatch(outbound);
    await handleLlmBatch(servicesFor(env as Env), secondary.batch);

    expect(secondary.acked).toEqual([secondaryJob!.id]);
    expect(secondary.retried).toEqual([]);
    expect(await votesOf(seed.pairId)).toHaveLength(2);
    expect((await jobsOf(seed.roundId)).every((job) => job.status === "success")).toBe(
      true,
    );
    expect(await pairStatus(seed.pairId)).toBe("finalized");
    const labels = await activeLabels(seed.projectId, seed.queryId, seed.productId);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 2, source: "llm" });
    expect(calls).toHaveLength(2);
  });

  it("finalizes a high-confidence primary vote without creating a secondary job", async () => {
    const seed = await seedCascadePairJob();
    await seedPassingConfidenceGate(seed);
    const { queue, outbound } = capturingQueue();
    stubLlmFetch(() => ({ grade: 3, reason: "confident", confidence: 0.95 }));

    await handleLlmBatch(
      servicesWith({ llmAnnotate: queue }),
      mockBatch([pairMessage(seed)]).batch,
    );

    expect(await pairStatus(seed.pairId)).toBe("finalized");
    expect(await jobsOf(seed.roundId)).toHaveLength(1);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect((await votesOf(seed.pairId))[0].confidence).toBe(0.95);
    expect(outbound).toEqual([]);
    expect(await routingOf(seed.pairId)).toHaveLength(1);
    expect((await routingOf(seed.pairId))[0]).toMatchObject({
      decision: "finalize_single",
      triggers: JSON.stringify([]),
      primaryConfidence: 0.95,
      secondaryJobId: null,
      note: null,
    });
    const labels = await activeLabels(seed.projectId, seed.queryId, seed.productId);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 3, source: "llm" });
  });

  it("degrades to single-vote finalization with a note when the secondary is disabled", async () => {
    const seed = await seedCascadePairJob({ secondary: { enabled: 0 } });
    await seedPassingConfidenceGate(seed);
    const { queue, outbound } = capturingQueue();
    stubLlmFetch(() => ({ grade: 1, reason: "uncertain", confidence: 0.1 }));

    await handleLlmBatch(
      servicesWith({ llmAnnotate: queue }),
      mockBatch([pairMessage(seed)]).batch,
    );

    expect(await pairStatus(seed.pairId)).toBe("finalized");
    expect(await jobsOf(seed.roundId)).toHaveLength(1);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect(outbound).toEqual([]);
    expect((await routingOf(seed.pairId))[0]).toMatchObject({
      decision: "finalize_single",
      triggers: JSON.stringify(["confidence"]),
      primaryConfidence: 0.1,
      secondaryJobId: null,
      note: "secondary_unavailable",
    });
  });

  it("skips the historical-category query when category routing is disabled", async () => {
    const seed = await seedCascadePairJob({
      routing: {
        confidence_trigger: false,
        new_category_ratio: 0,
        slice_categories: [],
      },
    });
    const { queue } = capturingQueue();
    stubLlmFetch(() => ({ grade: 3, reason: "confident", confidence: 0.95 }));
    const queries: string[] = [];

    await handleLlmBatch(
      servicesWith({ DB: dbWithQueryLog(queries), llmAnnotate: queue }),
      mockBatch([pairMessage(seed)]).batch,
    );

    const categoryQueries = queries.filter(
      (query) => /^select distinct/i.test(query) && query.includes("product_snapshots"),
    );
    expect(categoryQueries).toEqual([]);
    expect(await pairStatus(seed.pairId)).toBe("finalized");
  });

  it("loads historical categories once per consumer batch and round", async () => {
    const seed = await seedCascadePairJob({
      routing: { new_category_ratio: 1, slice_categories: [] },
    });
    await seedPassingConfidenceGate(seed);
    const second = await addPairJob(seed);
    await db
      .update(pairs)
      .set({ humanVotesRequired: 0 })
      .where(eq(pairs.id, second.pairId));
    const { queue } = capturingQueue();
    stubLlmFetch(() => ({ grade: 3, reason: "confident", confidence: 0.95 }));
    const queries: string[] = [];
    const secondMessage = pairMessage({
      roundId: seed.roundId,
      pairId: second.pairId,
      configId: seed.configId,
      jobId: second.jobId,
    });

    await handleLlmBatch(
      servicesWith({ DB: dbWithQueryLog(queries), llmAnnotate: queue }),
      mockBatch([pairMessage(seed), secondMessage]).batch,
    );

    const categoryQueries = queries.filter(
      (query) => /^select distinct/i.test(query) && query.includes("product_snapshots"),
    );
    expect(categoryQueries).toHaveLength(1);
  });

  it("replays pre-success crashes from the stored vote without duplicate routings, jobs, votes, or messages", async () => {
    const seed = await seedCascadePairJob();
    await seedPassingConfidenceGate(seed);
    const { queue, outbound } = capturingQueue();
    let providerCalls = 0;
    stubLlmFetch(() => {
      providerCalls += 1;
      return providerCalls === 1
        ? { grade: 1, reason: "stored primary", confidence: 0.2 }
        : { grade: 3, reason: "redelivery must not replace stored vote", confidence: 0.99 };
    });
    let failureStage = 1;
    const brokenDb = dbWithInjectedFailure((query) => {
      if (
        failureStage === 1 &&
        /INSERT INTO "llm_cascade_routings"/i.test(query)
      ) {
        failureStage = 2;
        return true;
      }
      if (failureStage === 2 && /UPDATE "llm_jobs"/i.test(query)) {
        failureStage = 3;
        return true;
      }
      return false;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const message = pairMessage(seed);

    const afterVote = mockBatch([message]);
    await handleLlmBatch(
      servicesWith({ DB: brokenDb, llmAnnotate: queue }),
      afterVote.batch,
    );
    expect(afterVote.retried).toEqual([seed.jobId]);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect(await routingOf(seed.pairId)).toHaveLength(0);
    expect(await jobsOf(seed.roundId)).toHaveLength(1);

    const afterSecondary = mockBatch([message]);
    await handleLlmBatch(
      servicesWith({ DB: brokenDb, llmAnnotate: queue }),
      afterSecondary.batch,
    );
    expect(afterSecondary.retried).toEqual([seed.jobId]);
    expect(await routingOf(seed.pairId)).toHaveLength(1);
    expect(await jobsOf(seed.roundId)).toHaveLength(2);
    expect(outbound).toHaveLength(1);

    const converged = mockBatch([message]);
    await handleLlmBatch(
      servicesWith({ DB: brokenDb, llmAnnotate: queue }),
      converged.batch,
    );

    expect(converged.acked).toEqual([seed.jobId]);
    expect(converged.retried).toEqual([]);
    expect(providerCalls).toBe(3); // pre-success redelivery may re-call the LLM
    expect(await jobOf(seed.jobId)).toMatchObject({ status: "success", attempts: 1 });
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect((await votesOf(seed.pairId))[0]).toMatchObject({
      grade: 1,
      reason: "stored primary",
      confidence: 0.2,
    });
    expect(await routingOf(seed.pairId)).toHaveLength(1);
    expect((await routingOf(seed.pairId))[0]).toMatchObject({
      decision: "escalate",
      triggers: JSON.stringify(["confidence"]),
      primaryConfidence: 0.2,
    });
    expect(await jobsOf(seed.roundId)).toHaveLength(2);
    expect(outbound).toHaveLength(1);
    expect(await pairStatus(seed.pairId)).toBe("rating");
    errorSpy.mockRestore();
  });

  it("replays a failed secondary queue send without duplicating the job or changing the stored vote", async () => {
    const seed = await seedCascadePairJob();
    await seedPassingConfidenceGate(seed);
    const outbound: LlmMessageBody[] = [];
    let sendAttempts = 0;
    const queue = {
      sendBatch: async (messages: Iterable<{ body: LlmMessageBody }>) => {
        sendAttempts += 1;
        if (sendAttempts === 1) throw new Error("queue unavailable before send");
        for (const message of messages) outbound.push(message.body);
      },
    } as unknown as JobQueue<LlmMessageBody>;
    let providerCalls = 0;
    stubLlmFetch(() => {
      providerCalls += 1;
      return providerCalls === 1
        ? { grade: 1, reason: "stored primary", confidence: 0.2 }
        : { grade: 3, reason: "ignored redelivery", confidence: 0.99 };
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const message = pairMessage(seed);

    const stranded = mockBatch([message]);
    await handleLlmBatch(
      servicesWith({ llmAnnotate: queue }),
      stranded.batch,
    );
    expect(stranded.retried).toEqual([seed.jobId]);
    expect(await jobsOf(seed.roundId)).toHaveLength(2);
    expect(outbound).toHaveLength(0);

    const replayed = mockBatch([message]);
    await handleLlmBatch(
      servicesWith({ llmAnnotate: queue }),
      replayed.batch,
    );

    expect(replayed.acked).toEqual([seed.jobId]);
    expect(replayed.retried).toEqual([]);
    expect(sendAttempts).toBe(2);
    expect(outbound).toHaveLength(1);
    expect(await jobsOf(seed.roundId)).toHaveLength(2);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect((await votesOf(seed.pairId))[0]).toMatchObject({
      grade: 1,
      confidence: 0.2,
    });
    expect((await routingOf(seed.pairId))[0]).toMatchObject({
      decision: "escalate",
      primaryConfidence: 0.2,
    });
    errorSpy.mockRestore();
  });

  it("re-runs only idempotent resolution when a successful primary message is redelivered", async () => {
    const seed = await seedCascadePairJob();
    await seedPassingConfidenceGate(seed);
    const { queue, outbound } = capturingQueue();
    const { calls } = stubLlmFetch(() => ({
      grade: 2,
      reason: "confident",
      confidence: 0.99,
    }));
    const message = pairMessage(seed);
    await handleLlmBatch(
      servicesWith({ llmAnnotate: queue }),
      mockBatch([message]).batch,
    );

    const redelivered = mockBatch([message]);
    await handleLlmBatch(
      servicesWith({ llmAnnotate: queue }),
      redelivered.batch,
    );

    expect(redelivered.acked).toEqual([seed.jobId]);
    expect(redelivered.retried).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect(await routingOf(seed.pairId)).toHaveLength(1);
    expect(await jobsOf(seed.roundId)).toHaveLength(1);
    expect(outbound).toHaveLength(0);
    expect(await pairStatus(seed.pairId)).toBe("finalized");
    expect(
      await activeLabels(seed.projectId, seed.queryId, seed.productId),
    ).toHaveLength(1);
  });

  it("recovers a crash after routing insertion but before secondary-job insertion", async () => {
    const seed = await seedCascadePairJob();
    await seedPassingConfidenceGate(seed);
    const { queue, outbound } = capturingQueue();
    stubLlmFetch(() => ({ grade: 1, reason: "stored primary", confidence: 0.2 }));
    let failSecondaryInsert = true;
    const brokenDb = dbWithInjectedFailure((query) => {
      if (failSecondaryInsert && /INSERT INTO "llm_jobs"/i.test(query)) {
        failSecondaryInsert = false;
        return true;
      }
      return false;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const message = pairMessage(seed);

    try {
      const interrupted = mockBatch([message]);
      await handleLlmBatch(
        servicesWith({ DB: brokenDb, llmAnnotate: queue }),
        interrupted.batch,
      );
      expect(interrupted.retried).toEqual([seed.jobId]);
      expect(await routingOf(seed.pairId)).toHaveLength(1);
      expect(await jobsOf(seed.roundId)).toHaveLength(1);
      expect(outbound).toHaveLength(0);

      const replayed = mockBatch([message]);
      await handleLlmBatch(
        servicesWith({ llmAnnotate: queue }),
        replayed.batch,
      );
      expect(replayed.acked).toEqual([seed.jobId]);
      expect(replayed.retried).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }

    expect(await jobsOf(seed.roundId)).toHaveLength(2);
    expect(await routingOf(seed.pairId)).toHaveLength(1);
    expect(await votesOf(seed.pairId)).toHaveLength(1);
    expect(outbound).toHaveLength(1);
  });

  it("converges after queue acceptance but before secondary_job_id is recorded", async () => {
    const seed = await seedCascadePairJob();
    await seedPassingConfidenceGate(seed);
    const { queue, outbound } = capturingQueue();
    stubLlmFetch(() => ({ grade: 2, reason: "stored primary", confidence: 0.2 }));
    let failMarkerUpdate = true;
    const brokenDb = dbWithInjectedFailure((query) => {
      if (failMarkerUpdate && /UPDATE "llm_cascade_routings"/i.test(query)) {
        failMarkerUpdate = false;
        return true;
      }
      return false;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const message = pairMessage(seed);

    try {
      const interrupted = mockBatch([message]);
      await handleLlmBatch(
        servicesWith({ DB: brokenDb, llmAnnotate: queue }),
        interrupted.batch,
      );
      expect(interrupted.retried).toEqual([seed.jobId]);
      expect(outbound).toHaveLength(1);
      expect((await routingOf(seed.pairId))[0].secondaryJobId).toBeNull();

      const replayed = mockBatch([message]);
      await handleLlmBatch(
        servicesWith({ llmAnnotate: queue }),
        replayed.batch,
      );
      expect(replayed.acked).toEqual([seed.jobId]);
      expect(replayed.retried).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }

    // The queue message may be duplicated, but both deliveries name the same
    // durable job and conditional vote insertion keeps exactly one ballot.
    expect(outbound).toHaveLength(2);
    expect(outbound[0]).toEqual(outbound[1]);
    const firstDelivery = mockBatch([outbound[0]]);
    await handleLlmBatch(servicesFor(env as Env), firstDelivery.batch);
    const duplicateDelivery = mockBatch([outbound[1]]);
    await handleLlmBatch(servicesFor(env as Env), duplicateDelivery.batch);
    expect(await jobsOf(seed.roundId)).toHaveLength(2);
    expect(await votesOf(seed.pairId)).toHaveLength(2);
    expect((await routingOf(seed.pairId))[0].secondaryJobId).toBe(
      (outbound[0] as { job_id: string }).job_id,
    );
  });

  for (const recordedSecondary of [false, true]) {
    it(`does not recreate secondary work when fallback interrupts a primary replay (secondary_job_id ${recordedSecondary ? "recorded" : "NULL"})`, async () => {
      const seed = await seedCascadePairJob();
      await seedPassingConfidenceGate(seed);
      const failedSecondaryJobId = crypto.randomUUID();
      await db.insert(llmJobs).values({
        id: failedSecondaryJobId,
        roundId: seed.roundId,
        pairId: seed.pairId,
        llmConfigId: seed.secondaryConfigId,
        status: "failed",
        attempts: 3,
        promptVersion: 1,
        model: "secondary-model",
        promptTemplate: "template",
      });
      await db.insert(judgments).values({
        id: crypto.randomUUID(),
        pairId: seed.pairId,
        source: "llm",
        grade: 1,
        reason: "stored primary",
        confidence: 0.2,
        llmConfigId: seed.configId,
      });
      await db.insert(llmCascadeRoutings).values({
        id: crypto.randomUUID(),
        pairId: seed.pairId,
        roundId: seed.roundId,
        decision: "escalate",
        triggers: JSON.stringify(["confidence"]),
        primaryConfidence: 0.2,
        secondaryJobId: recordedSecondary ? failedSecondaryJobId : null,
      });

      let providerStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        providerStarted = resolve;
      });
      let releaseProvider!: () => void;
      const providerGate = new Promise<void>((resolve) => {
        releaseProvider = resolve;
      });
      stubLlmFetch(async () => {
        providerStarted();
        await providerGate;
        return { grade: 3, reason: "late replay", confidence: 0.9 };
      });
      const { queue, outbound } = capturingQueue();
      const replay = mockBatch([pairMessage(seed)]);
      const processing = handleLlmBatch(
        servicesWith({ llmAnnotate: queue }),
        replay.batch,
      );
      await started;

      const fallback = await api(`/api/rounds/${seed.roundId}/annotate/fallback`, {
        method: "POST",
        cookie: adminCookie,
      });
      expect(fallback.status).toBe(200);
      expect(await fallback.json()).toEqual({ demoted: 1 });
      expect(await jobsOf(seed.roundId)).toHaveLength(0);
      releaseProvider();
      await processing;

      expect(replay.acked).toEqual([seed.jobId]);
      expect(replay.retried).toEqual([]);
      expect(await jobsOf(seed.roundId)).toHaveLength(0);
      expect(outbound).toEqual([]);
      expect(await votesOf(seed.pairId)).toHaveLength(1);
      expect((await roundPairs(seed.roundId))[0].humanVotesRequired).toBe(1);
      expect(await pairStatus(seed.pairId)).not.toBe("finalized");
    });
  }
});

// ---------------------------------------------------------------------------
// POST /api/rounds/:id/annotate/retry (M7 Task 7)
// ---------------------------------------------------------------------------

describe("POST /api/rounds/:id/annotate/retry", () => {
  it("retries a failed job end-to-end while the round is rating", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    stubLlmFetch(() => jsonResponse({ error: "boom" }, 500));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [["rt1-p1", "Product R1"]],
    );
    const started = await api(`/api/rounds/${roundId}/start`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(started.status).toBe(200);

    // The real queue consumer permanently records the business failure.
    await waitFor(async () => {
      const jobs = await jobsOf(roundId);
      return jobs.length === 1 && jobs[0].status === "failed";
    });

    // The provider recovers; the PM retries — allowed in any round status.
    stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    const res = await api(`/api/rounds/${roundId}/annotate/retry`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 1 });

    await waitFor(async () => (await jobsOf(roundId))[0]?.status === "success");
    const job = (await jobsOf(roundId))[0];
    // attempts restarted at 0, then one successful annotation.
    expect(job).toMatchObject({ status: "success", attempts: 1, error: null });
    const [pair] = await roundPairs(roundId);
    expect(pair.status).toBe("rating");
    const votes = await votesOf(pair.id);
    expect(votes).toHaveLength(1);
    expect(votes[0]).toMatchObject({
      source: "llm",
      grade: 2,
      llmConfigId: cid,
    });
  });

  it("rescues a stale pending job (stranded sendBatch) and leaves fresh pending jobs untouched", async () => {
    const seed = await seedPairJob();
    const extra = await addPairJob(seed);
    // T4 Minor ② shape: the job row exists but its queue message never
    // arrived (the enqueue sendBatch stranded) — pending with an updated_at
    // older than the staleness window.
    await db
      .update(llmJobs)
      .set({ updatedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(llmJobs.id, seed.jobId));

    stubLlmFetch(() => ({ grade: 2, reason: "相关" }));
    const res = await api(`/api/rounds/${seed.roundId}/annotate/retry`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 1 });

    // The redispatched message is consumed for real (miniflare queue).
    await waitFor(async () => (await jobOf(seed.jobId)).status === "success");
    const rescued = await jobOf(seed.jobId);
    expect(rescued).toMatchObject({ status: "success", attempts: 1, error: null });
    expect(await votesOf(seed.pairId)).toHaveLength(1);

    // The fresh pending job was NOT reset or redispatched.
    const fresh = await jobOf(extra.jobId);
    expect(fresh).toMatchObject({ status: "pending", attempts: 0, error: null });
    expect(await votesOf(extra.pairId)).toHaveLength(0);
  });

  it("returns { retried: 0 } without touching jobs when nothing is retryable", async () => {
    const seed = await seedPairJob(); // fresh pending job, no queue message
    const res = await api(`/api/rounds/${seed.roundId}/annotate/retry`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: 0 });

    const job = await jobOf(seed.jobId);
    expect(job).toMatchObject({ status: "pending", attempts: 0, error: null });
  });

  it("forbids raters (403) and hides cross-tenant rounds (404)", async () => {
    const seed = await seedPairJob();
    const rater = await makeCookie("rater");
    for (const path of ["annotate/retry", "annotate/fallback"]) {
      const forbidden = await api(`/api/rounds/${seed.roundId}/${path}`, {
        method: "POST",
        cookie: rater.cookie,
      });
      expect(forbidden.status).toBe(403);
      expect(await forbidden.json()).toEqual({ error: "forbidden" });
    }

    const otherTenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: otherTenantId, name: "Other" });
    const outsider = await makeCookie("tenant_admin", otherTenantId);
    for (const path of ["annotate/retry", "annotate/fallback"]) {
      const missing = await api(`/api/rounds/${seed.roundId}/${path}`, {
        method: "POST",
        cookie: outsider.cookie,
      });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: "not_found" });
    }
  });
});

// ---------------------------------------------------------------------------
// POST /api/rounds/:id/annotate/fallback (M7 Task 7)
// ---------------------------------------------------------------------------

describe("POST /api/rounds/:id/annotate/fallback", () => {
  it("demotes permanently-failed pairs to two-human voting and restores dispatch", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    stubLlmFetch(() => jsonResponse({ error: "boom" }, 500));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [
        ["fb1-p1", "Product F1"],
        ["fb1-p2", "Product F2"],
      ],
    );
    const started = await api(`/api/rounds/${roundId}/start`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(started.status).toBe(200);
    await waitFor(async () => {
      const jobs = await jobsOf(roundId);
      return jobs.length === 2 && jobs.every((j) => j.status === "failed");
    });

    const res = await api(`/api/rounds/${roundId}/annotate/fallback`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ demoted: 2 });

    const roundPairRows = await roundPairs(roundId);
    expect(roundPairRows).toHaveLength(2);
    for (const pair of roundPairRows) {
      expect(pair.humanVotesRequired).toBe(2);
    }
    // All llm jobs of the demoted pairs are gone (no duplicate vote dispatch).
    expect(await jobsOf(roundId)).toHaveLength(0);

    // Dispatch restored: two raters independently claim the SAME pair.
    const rater1 = await makeQualifiedRater(db, env.SESSIONS, {
      email: `fb1-a-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const rater2 = await makeQualifiedRater(db, env.SESSIONS, {
      email: `fb1-b-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const first = await api(`/api/projects/${projectId}/tasks/next`, {
      cookie: rater1.cookie,
    });
    expect(first.status).toBe(200);
    const firstTask = ((await first.json()) as {
      task: { assignment_id: string; pair: { id: string } } | null;
    }).task;
    expect(firstTask).not.toBeNull();
    const second = await api(`/api/projects/${projectId}/tasks/next`, {
      cookie: rater2.cookie,
    });
    expect(second.status).toBe(200);
    const secondTask = ((await second.json()) as {
      task: { assignment_id: string; pair: { id: string } } | null;
    }).task;
    expect(secondTask).not.toBeNull();
    expect(secondTask!.pair.id).toBe(firstTask!.pair.id);
    const claims = await db
      .select()
      .from(assignments)
      .where(eq(assignments.pairId, firstTask!.pair.id));
    expect(claims).toHaveLength(2);

    // Idempotent: a second fallback demotes nothing.
    const again = await api(`/api/rounds/${roundId}/annotate/fallback`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ demoted: 0 });
  });

  it("demotes a human-first pair after permanent LLM failure and completes with two humans", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    stubLlmFetch(() => jsonResponse({ error: "boom" }, 500));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [["fb2-p1", "Product F3"]],
    );
    const [pair] = await roundPairs(roundId);
    await waitFor(async () => {
      const jobs = await jobsOf(roundId);
      return jobs.length === 1 && jobs[0].status === "failed";
    });

    // The human vote landed first (recorded; the llm vote never will).
    const firstRater = await makeCookie("rater");
    const assignmentId = await seedAssignment(pair.id, firstRater.userId);
    const submit = await api(`/api/tasks/${assignmentId}/submit`, {
      method: "POST",
      cookie: firstRater.cookie,
      body: JSON.stringify({ grade: 2 }),
    });
    expect(submit.status).toBe(200);
    expect(await submit.json()).toEqual({ result: "recorded" });
    expect(await pairStatus(pair.id)).toBe("rating");

    const res = await api(`/api/rounds/${roundId}/annotate/fallback`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ demoted: 1 });

    // One existing human vote + one missing vote => two human votes required
    // in total, so exactly one more human can claim. The LLM job is gone but
    // the first human vote is preserved.
    const after = await roundPairs(roundId);
    expect(after[0].humanVotesRequired).toBe(2);
    expect(await jobsOf(roundId)).toHaveLength(0);
    expect(await votesOf(pair.id)).toHaveLength(1);

    const started = await api(`/api/rounds/${roundId}/start`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(started.status).toBe(200);
    const secondRater = await makeQualifiedRater(db, env.SESSIONS, {
      email: `fb2-second-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const next = await api(`/api/projects/${projectId}/tasks/next`, {
      cookie: secondRater.cookie,
    });
    expect(next.status).toBe(200);
    const task = ((await next.json()) as {
      task: { assignment_id: string; pair: { id: string } } | null;
    }).task;
    expect(task?.pair.id).toBe(pair.id);
    const secondSubmit = await api(`/api/tasks/${task!.assignment_id}/submit`, {
      method: "POST",
      cookie: secondRater.cookie,
      body: JSON.stringify({ grade: 2 }),
    });
    expect(secondSubmit.status).toBe(200);
    expect(await secondSubmit.json()).toEqual({ result: "agreed" });
    expect(await pairStatus(pair.id)).toBe("finalized");
    const votes = await votesOf(pair.id);
    expect(votes).toHaveLength(2);
    expect(votes.every((vote) => vote.source === "human")).toBe(true);
    const labels = await activeLabels(projectId, queryId, "fb2-p1");
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 2, source: "human" });
  });

  it("demotes an llm_panel pair when both config jobs failed", async () => {
    const { projectId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, { name: "model-a", model: "model-a" });
    const cidB = await makeLlmConfig(projectId, { name: "model-b", model: "model-b" });
    stubLlmFetch(() => jsonResponse({ error: "boom" }, 500));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
      [["fb3-p1", "Product F4"]],
    );
    await waitFor(async () => {
      const jobs = await jobsOf(roundId);
      return jobs.length === 2 && jobs.every((j) => j.status === "failed");
    });

    const res = await api(`/api/rounds/${roundId}/annotate/fallback`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ demoted: 1 });

    const [pair] = await roundPairs(roundId);
    expect(pair.humanVotesRequired).toBe(2);
    expect(await jobsOf(roundId)).toHaveLength(0);
  });

  it("demotes an llm_panel pair with one llm vote and one failed job to one human vote", async () => {
    const { projectId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, { name: "model-a", model: "model-a" });
    const cidB = await makeLlmConfig(projectId, { name: "model-b", model: "model-b" });
    stubLlmFetch((body) => {
      if (body.model === "model-a") return { grade: 3, reason: "完全相关" };
      return jsonResponse({ error: "boom" }, 500);
    });
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
      [["fb4-p1", "Product F5"]],
    );
    await waitFor(async () => {
      const jobs = await jobsOf(roundId);
      return (
        jobs.length === 2 &&
        jobs.some((j) => j.status === "success") &&
        jobs.some((j) => j.status === "failed")
      );
    });
    const [pair] = await roundPairs(roundId);
    const votesBefore = await votesOf(pair.id);
    expect(votesBefore).toHaveLength(1);
    expect(votesBefore[0].source).toBe("llm");

    const res = await api(`/api/rounds/${roundId}/annotate/fallback`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ demoted: 1 });

    // Zero human votes + one missing vote => hvr=1. The surviving LLM vote
    // participates in the final two-vote resolution; both job rows are gone.
    const after = await roundPairs(roundId);
    expect(after[0].humanVotesRequired).toBe(1);
    expect(await jobsOf(roundId)).toHaveLength(0);
    const votesAfter = await votesOf(pair.id);
    expect(votesAfter).toHaveLength(1);
    expect(votesAfter[0].source).toBe("llm");
  });

  it("deletes pending as well as failed llm_jobs when demoting a pair", async () => {
    const { projectId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, { name: "model-a", model: "model-a" });
    const cidB = await makeLlmConfig(projectId, { name: "model-b", model: "model-b" });
    stubLlmFetch(() => jsonResponse({ error: "boom" }, 500));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "llm_panel", llm_config_ids: [cidA, cidB] },
      [["fb5-p1", "Product F6"]],
    );
    await waitFor(async () => {
      const jobs = await jobsOf(roundId);
      return jobs.length === 2 && jobs.every((j) => j.status === "failed");
    });
    const [pair] = await roundPairs(roundId);

    // Artifically resurrect one job to pending: the pair now has a mix of
    // pending and failed llm_jobs, but still zero votes.
    const failedJobs = await jobsOf(roundId);
    await db
      .update(llmJobs)
      .set({ status: "pending", attempts: 0, error: null })
      .where(eq(llmJobs.id, failedJobs[0].id));

    const res = await api(`/api/rounds/${roundId}/annotate/fallback`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ demoted: 1 });

    const after = await roundPairs(roundId);
    expect(after[0].humanVotesRequired).toBe(2);
    expect(await jobsOf(roundId)).toHaveLength(0);
    expect(await votesOf(pair.id)).toHaveLength(0);
  });

  it("does not accept a provider result that returns after fallback deleted its job", async () => {
    const seed = await seedPairJob();
    const failedConfigId = await makeLlmConfig(seed.projectId, {
      name: "failed-model",
      model: "failed-model",
    });
    await db.insert(llmJobs).values({
      id: crypto.randomUUID(),
      roundId: seed.roundId,
      pairId: seed.pairId,
      llmConfigId: failedConfigId,
      status: "failed",
      attempts: 3,
      error: "permanent failure",
      promptVersion: 1,
    });
    await db
      .update(evalRounds)
      .set({
        config: JSON.stringify({
          judging: {
            mode: "llm_panel",
            llm_config_ids: [seed.configId, failedConfigId],
          },
        }),
      })
      .where(eq(evalRounds.id, seed.roundId));
    await db
      .update(pairs)
      .set({ humanVotesRequired: 0 })
      .where(eq(pairs.id, seed.pairId));

    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    stubLlmFetch(async () => {
      providerStarted();
      await providerGate;
      return { grade: 2, reason: "late LLM vote" };
    });
    const { batch, acked, retried } = mockBatch([pairMessage(seed)]);
    const processing = handleLlmBatch(servicesFor(env as Env), batch);
    await started;

    const fallback = await api(`/api/rounds/${seed.roundId}/annotate/fallback`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(fallback.status).toBe(200);
    expect(await fallback.json()).toEqual({ demoted: 1 });
    expect(await jobsOf(seed.roundId)).toHaveLength(0);
    expect((await roundPairs(seed.roundId))[0].humanVotesRequired).toBe(2);

    releaseProvider();
    await processing;
    expect(acked).toEqual([seed.jobId]);
    expect(retried).toEqual([]);
    // The late provider result is acked but cannot recreate a deleted job's
    // vote. Human fallback therefore starts from zero votes, not a phantom
    // third ballot later in arbitration.
    expect(await votesOf(seed.pairId)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// tasks/next with human_votes_required = 1 (T4 Minor ③)
// ---------------------------------------------------------------------------

describe("tasks/next dispatch with human_votes_required=1", () => {
  it("human_llm pair: one claim fills the pair — no second dispatch, then the agreeing submit finalizes", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    stubLlmFetch(() => ({ grade: 3, reason: "完全相关" }));
    const roundId = await createRoundWithImport(
      projectId,
      { mode: "human_llm", llm_config_ids: [cid] },
      [["hvr1-p1", "Product H1"]],
    );
    const started = await api(`/api/rounds/${roundId}/start`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(started.status).toBe(200);
    const [pair] = await roundPairs(roundId);
    expect(pair.humanVotesRequired).toBe(1);
    // The llm vote is in; the pair waits for its single human vote.
    await waitFor(async () => (await pairStatus(pair.id)) === "rating");

    const rater1 = await makeQualifiedRater(db, env.SESSIONS, {
      email: `hvr1-a-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const rater2 = await makeQualifiedRater(db, env.SESSIONS, {
      email: `hvr1-b-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });

    const first = await api(`/api/projects/${projectId}/tasks/next`, {
      cookie: rater1.cookie,
    });
    expect(first.status).toBe(200);
    const firstTask = ((await first.json()) as {
      task: { assignment_id: string; pair: { id: string } } | null;
    }).task;
    expect(firstTask?.pair.id).toBe(pair.id);

    // hvr=1: the single claim already fills the pair — a second rater gets
    // nothing even though the pair is still in rating.
    const second = await api(`/api/projects/${projectId}/tasks/next`, {
      cookie: rater2.cookie,
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ task: null });

    // The claimed rater submits the agreeing vote → finalized human_llm.
    const submit = await api(`/api/tasks/${firstTask!.assignment_id}/submit`, {
      method: "POST",
      cookie: rater1.cookie,
      body: JSON.stringify({ grade: 3 }),
    });
    expect(submit.status).toBe(200);
    expect(await submit.json()).toEqual({ result: "agreed" });
    expect(await pairStatus(pair.id)).toBe("finalized");
    const claims = await db
      .select()
      .from(assignments)
      .where(eq(assignments.pairId, pair.id));
    expect(claims).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// GET /api/rounds/:id/progress — llm stats (M7 Task 7)
// ---------------------------------------------------------------------------

describe("GET /api/rounds/:id/progress — llm stats", () => {
  it("reports llm job tallies, and null for a round without llm jobs", async () => {
    const seed = await seedPairJob();
    const second = await addPairJob(seed);
    const third = await addPairJob(seed);
    await db
      .update(llmJobs)
      .set({ status: "success", attempts: 1 })
      .where(eq(llmJobs.id, seed.jobId));
    await db
      .update(llmJobs)
      .set({ status: "failed", attempts: 3, error: "boom" })
      .where(eq(llmJobs.id, second.jobId));
    // third stays pending.

    const res = await api(`/api/rounds/${seed.roundId}/progress`, {
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { llm: unknown };
    expect(body.llm).toEqual({ total: 3, pending: 1, success: 1, failed: 1 });

    // A human round never enqueues llm jobs → null (not zeroes).
    const { projectId } = await seedProject();
    const humanRoundId = await createRoundWithImport(
      projectId,
      { mode: "human", llm_config_ids: [] },
      [["pg1-p1", "Product P1"]],
    );
    const res2 = await api(`/api/rounds/${humanRoundId}/progress`, {
      cookie: adminCookie,
    });
    expect(res2.status).toBe(200);
    expect(((await res2.json()) as { llm: unknown }).llm).toBeNull();
  });
});
