/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  goldenTasks,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  memberships,
  productSnapshots,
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
import { servicesFor } from "./helpers";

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
 *  uses its own project so golden banks and runs never leak across tests. */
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

/** Seeds one golden task; withSnapshot=false leaves the product without any
 *  product_snapshots row (the snapshot_not_found case). */
async function seedGoldenTask(
  projectId: string,
  queryId: string,
  opts: { grade: number; title?: string; withSnapshot?: boolean; active?: number },
): Promise<{ taskId: string; productId: string }> {
  const productId = `gp-${crypto.randomUUID()}`;
  const taskId = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id: taskId,
    projectId,
    queryId,
    productId,
    grade: opts.grade,
    rationale: "黄金题",
    active: opts.active ?? 1,
  });
  if (opts.withSnapshot !== false) {
    await db.insert(productSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      productId,
      title: opts.title ?? "Golden Product",
      category: "kitchen",
      price: "19.9",
      fingerprint: `fp-${productId}`,
    });
  }
  return { taskId, productId };
}

/** Directly seeds a calibration run (no queue messages) for the
 *  deterministic consumer tests. */
async function seedRun(
  projectId: string,
  configId: string,
  opts: {
    status?: "running" | "done";
    model?: string;
    promptTemplate?: string;
    createdAt?: Date;
  } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(llmCalibrationRuns).values({
    id,
    projectId,
    llmConfigId: configId,
    status: opts.status ?? "running",
    promptVersion: 1,
    model: opts.model ?? "gpt-test",
    promptTemplate:
      opts.promptTemplate ?? "查询：{{query}} 商品：{{title}} 评分：{{grading}}",
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
  });
  return id;
}

async function seedItem(
  runId: string,
  goldenTaskId: string,
  opts: {
    status?: "pending" | "done" | "failed";
    expectedGrade?: number;
    attempts?: number;
  } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(llmCalibrationItems).values({
    id,
    runId,
    goldenTaskId,
    status: opts.status ?? "pending",
    attempts: opts.attempts ?? 0,
    expectedGrade: opts.expectedGrade ?? 2,
    ...(opts.status === "done"
      ? { llmGrade: 2, correct: 1, reason: "已判" }
      : {}),
  });
  return id;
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

// ---------------------------------------------------------------------------
// assertion helpers
// ---------------------------------------------------------------------------

async function runOf(runId: string) {
  const rows = await db
    .select()
    .from(llmCalibrationRuns)
    .where(eq(llmCalibrationRuns.id, runId));
  return rows[0];
}

function itemsOf(runId: string) {
  return db
    .select()
    .from(llmCalibrationItems)
    .where(eq(llmCalibrationItems.runId, runId));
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

function goldenMessage(runId: string, goldenTaskId: string): LlmMessageBody {
  return { kind: "golden", run_id: runId, golden_task_id: goldenTaskId };
}

function mockBatch(bodies: LlmMessageBody[]) {
  const acked: string[] = [];
  const retried: string[] = [];
  const label = (body: LlmMessageBody) =>
    body.kind === "golden" ? body.golden_task_id : "other";
  const batch: LlmBatch = {
    messages: bodies.map((body) => ({
      body,
      ack: () => acked.push(label(body)),
      retry: () => retried.push(label(body)),
    })),
  };
  return { batch, acked, retried };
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
}

/** Installs an LLM fetch stub. `handler` receives the request's model and
 *  rendered prompt content and returns either the annotation (wrapped into a
 *  chat payload) or a raw Response for failure injection. */
function stubLlmFetch(
  handler: (call: {
    model: string;
    content: string;
  }) => { grade: number; reason: string; confidence?: number } | Response,
): { calls: LlmCall[] } {
  const calls: LlmCall[] = [];
  setLlmFetchImpl(async (input, init) => {
    const body = JSON.parse(String(init?.body)) as LlmCall["body"];
    calls.push({ url: String(input), body });
    const out = handler({ model: body.model, content: body.messages[0].content });
    if (out instanceof Response) return out;
    return jsonResponse({
      choices: [{ message: { content: JSON.stringify(out) } }],
    });
  });
  return { calls };
}

const calibrationsPath = (projectId: string, cid: string) =>
  `/api/projects/${projectId}/llm-configs/${cid}/calibrations`;
const runsPath = (projectId: string) => `/api/projects/${projectId}/llm-calibrations`;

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
// POST /api/projects/:id/llm-configs/:cid/calibrations + reads
// ---------------------------------------------------------------------------

describe("golden calibration (real queue)", () => {
  it("runs two configs against the same golden set end-to-end (accuracy 1.0 vs 2/3)", async () => {
    const { projectId, queryId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, {
      name: "Model A",
      model: "model-a",
      promptTemplate: "CALIBRATION-SNAPSHOT {{query}} {{title}}",
    });
    const cidB = await makeLlmConfig(projectId, { name: "Model B", model: "model-b" });
    const expectedByTitle: Record<string, number> = {};
    for (const [title, grade] of [
      ["Alpha Widget", 3],
      ["Beta Widget", 1],
      ["Gamma Widget", 0],
    ] as const) {
      await seedGoldenTask(projectId, queryId, { grade, title });
      expectedByTitle[title] = grade;
    }
    const { calls } = stubLlmFetch(({ model, content }) => {
      const title = Object.keys(expectedByTitle).find((t) => content.includes(t));
      if (!title) throw new Error(`unexpected prompt: ${content}`);
      // model-b answers Beta Widget one grade too high — the calibration
      // must catch exactly that one mistake.
      const grade =
        model === "model-b" && title === "Beta Widget"
          ? 2
          : expectedByTitle[title];
      return { grade, reason: `${model} 判 ${title}` };
    });

    const resA = await api(calibrationsPath(projectId, cidA), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(resA.status).toBe(201);
    const bodyA = (await resA.json()) as { run_id: string; total: number };
    expect(bodyA.total).toBe(3);

    const resB = await api(calibrationsPath(projectId, cidB), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(resB.status).toBe(201);
    const bodyB = (await resB.json()) as { run_id: string; total: number };
    expect(bodyB.total).toBe(3);

    await waitFor(
      async () =>
        (await runOf(bodyA.run_id))?.status === "done" &&
        (await runOf(bodyB.run_id))?.status === "done",
    );

    // The run snapshots the config's model, template, and prompt_version.
    const runA = await runOf(bodyA.run_id);
    expect(runA).toMatchObject({
      llmConfigId: cidA,
      model: "model-a",
      promptTemplate: "CALIBRATION-SNAPSHOT {{query}} {{title}}",
      promptVersion: 1,
      status: "done",
    });

    // Items: A all correct, B wrong on Beta only.
    const itemsA = await itemsOf(bodyA.run_id);
    expect(itemsA).toHaveLength(3);
    expect(itemsA.every((i) => i.status === "done" && i.correct === 1)).toBe(true);
    const itemsB = await itemsOf(bodyB.run_id);
    const wrong = itemsB.filter((i) => i.correct === 0);
    expect(wrong).toHaveLength(1);
    expect(wrong[0]).toMatchObject({
      status: "done",
      expectedGrade: 1,
      llmGrade: 2,
    });

    // List: per-config comparison with computed accuracy.
    const list = await api(runsPath(projectId), { cookie: adminCookie });
    expect(list.status).toBe(200);
    const { runs } = (await list.json()) as { runs: Array<Record<string, unknown>> };
    expect(runs).toHaveLength(2);
    const rowA = runs.find((r) => r.llm_config_id === cidA)!;
    const rowB = runs.find((r) => r.llm_config_id === cidB)!;
    expect(rowA).toMatchObject({
      config_name: "Model A",
      model: "model-a",
      status: "done",
      prompt_version: 1,
      total: 3,
      done: 3,
      correct: 3,
      accuracy: 1,
    });
    expect(rowB).toMatchObject({
      config_name: "Model B",
      model: "model-b",
      status: "done",
      total: 3,
      done: 3,
      correct: 2,
      accuracy: 2 / 3,
    });

    // Detail: the wrong item carries the query text, product title and the
    // model's reason.
    const detail = await api(`${runsPath(projectId)}/${bodyB.run_id}`, {
      cookie: adminCookie,
    });
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      run: Record<string, unknown>;
      items: Array<Record<string, unknown>>;
    };
    expect(detailBody.run).toMatchObject({
      id: bodyB.run_id,
      status: "done",
      total: 3,
      done: 3,
      correct: 2,
      accuracy: 2 / 3,
    });
    expect(detailBody.items).toHaveLength(3);
    const wrongItem = detailBody.items.find((i) => i.correct === false)!;
    expect(wrongItem).toMatchObject({
      query_text: "coffee maker",
      product_title: "Beta Widget",
      expected_grade: 1,
      llm_grade: 2,
      reason: "model-b 判 Beta Widget",
      status: "done",
      error: null,
    });

    // Six real provider calls; the prompt carries the query and the title.
    expect(calls).toHaveLength(6);
    expect(calls[0].url).toBe("https://llm.example.com/v1/chat/completions");
    expect(calls[0].body.messages[0].content).toContain("coffee maker");
  });

  it("returns 409 calibration_running per config while a run is active; other configs run in parallel", async () => {
    const { projectId, queryId } = await seedProject();
    const cidA = await makeLlmConfig(projectId, { name: "A", model: "model-a" });
    const cidB = await makeLlmConfig(projectId, { name: "B", model: "model-b" });
    await seedGoldenTask(projectId, queryId, { grade: 2, title: "Par Widget" });
    stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const first = await api(calibrationsPath(projectId, cidA), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(first.status).toBe(201);
    const runA = ((await first.json()) as { run_id: string }).run_id;

    // Same config while running → 409; a different config → 201 (parallel).
    const conflict = await api(calibrationsPath(projectId, cidA), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "calibration_running" });
    const parallel = await api(calibrationsPath(projectId, cidB), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(parallel.status).toBe(201);
    const runB = ((await parallel.json()) as { run_id: string }).run_id;

    await waitFor(
      async () =>
        (await runOf(runA))?.status === "done" &&
        (await runOf(runB))?.status === "done",
    );

    // A finished run no longer blocks the next one.
    const again = await api(calibrationsPath(projectId, cidA), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(again.status).toBe(201);
    const runA2 = ((await again.json()) as { run_id: string }).run_id;
    // Drain the third run so no queue messages leak into later tests.
    await waitFor(async () => (await runOf(runA2))?.status === "done");
  });

  it("returns 409 llm_disabled for a disabled config", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId, { enabled: 0 });
    await seedGoldenTask(projectId, queryId, { grade: 2 });

    const res = await api(calibrationsPath(projectId, cid), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "llm_disabled" });
  });

  it("returns 400 no_golden_tasks when the project has no active golden tasks", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    // A delisted task does not count.
    await seedGoldenTask(projectId, queryId, { grade: 2, active: 0 });

    const res = await api(calibrationsPath(projectId, cid), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "no_golden_tasks" });
  });

  it("marks the item failed on an LLM 500 but still completes the run", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    await seedGoldenTask(projectId, queryId, { grade: 2, title: "Good Widget" });
    await seedGoldenTask(projectId, queryId, { grade: 1, title: "Bad Widget" });
    stubLlmFetch(({ content }) =>
      content.includes("Bad Widget")
        ? jsonResponse({ error: "boom" }, 500)
        : { grade: 2, reason: "相关" },
    );

    const res = await api(calibrationsPath(projectId, cid), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(201);
    const runId = ((await res.json()) as { run_id: string }).run_id;
    await waitFor(async () => (await runOf(runId))?.status === "done");

    const items = await itemsOf(runId);
    const failed = items.find((i) => i.status === "failed")!;
    expect(failed).toMatchObject({ attempts: 1, llmGrade: null, correct: null });
    expect(failed.error).toContain("HTTP 500");
    const done = items.find((i) => i.status === "done")!;
    expect(done).toMatchObject({ llmGrade: 2, correct: 1 });

    // The run completes; accuracy counts the failed item in total.
    const list = await api(runsPath(projectId), { cookie: adminCookie });
    const { runs } = (await list.json()) as { runs: Array<Record<string, unknown>> };
    expect(runs.find((r) => r.id === runId)).toMatchObject({
      status: "done",
      total: 2,
      done: 2,
      correct: 1,
      accuracy: 1 / 2,
    });
  });

  it("fails the item snapshot_not_found when the product has no snapshot", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    await seedGoldenTask(projectId, queryId, { grade: 2, title: "Snapped Widget" });
    await seedGoldenTask(projectId, queryId, {
      grade: 3,
      title: "Ghost Widget",
      withSnapshot: false,
    });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const res = await api(calibrationsPath(projectId, cid), {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(201);
    const runId = ((await res.json()) as { run_id: string }).run_id;
    await waitFor(async () => (await runOf(runId))?.status === "done");

    const items = await itemsOf(runId);
    const missing = items.find((i) => i.status === "failed")!;
    expect(missing.error).toBe("snapshot_not_found");
    expect(items.find((i) => i.status === "done")).toBeDefined();
    // The snapshot-less task never reaches the LLM.
    expect(calls).toHaveLength(1);
  });

  it("reports accuracy null for a run without items", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const runId = await seedRun(projectId, cid, { status: "done" });

    const list = await api(runsPath(projectId), { cookie: adminCookie });
    expect(list.status).toBe(200);
    const { runs } = (await list.json()) as { runs: Array<Record<string, unknown>> };
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: runId,
      total: 0,
      done: 0,
      correct: 0,
      accuracy: null,
      kappa: null,
      ece: null,
      confidence_gate: null,
    });

    const detail = await api(`${runsPath(projectId)}/${runId}`, {
      cookie: adminCookie,
    });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      run: Record<string, unknown>;
      items: unknown[];
      per_grade: unknown[];
    };
    expect(body.run).toMatchObject({
      id: runId,
      total: 0,
      accuracy: null,
      kappa: null,
      ece: null,
      confidence_gate: null,
    });
    expect(body.items).toEqual([]);
    expect(body.per_grade).toEqual([]);
  });

  it("lists runs newest-first", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const older = await seedRun(projectId, cid, {
      createdAt: new Date(Date.now() - 60_000),
    });
    const newer = await seedRun(projectId, cid, {
      createdAt: new Date(),
    });

    const list = await api(runsPath(projectId), { cookie: adminCookie });
    expect(list.status).toBe(200);
    const { runs } = (await list.json()) as {
      runs: Array<{ id: string; created_at: string }>;
    };
    expect(runs.map((r) => r.id)).toEqual([newer, older]);
  });

  it("enforces auth, roles and tenancy on all four endpoints", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    await seedGoldenTask(projectId, queryId, { grade: 2 });
    const runId = await seedRun(projectId, cid, { status: "done" });

    // 401 without a session.
    expect(
      (await api(calibrationsPath(projectId, cid), { method: "POST" })).status,
    ).toBe(401);
    expect((await api(runsPath(projectId))).status).toBe(401);

    // 403 for raters.
    const rater = await makeCookie("rater");
    expect(
      (
        await api(calibrationsPath(projectId, cid), {
          method: "POST",
          cookie: rater.cookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (await api(runsPath(projectId), { cookie: rater.cookie })).status,
    ).toBe(403);
    expect(
      (await api(`${runsPath(projectId)}/${runId}`, { cookie: rater.cookie }))
        .status,
    ).toBe(403);
    expect(
      (
        await api(`${runsPath(projectId)}/${runId}/retry`, {
          method: "POST",
          cookie: rater.cookie,
        })
      ).status,
    ).toBe(403);

    // 404 for an unknown config.
    const missing = await api(
      calibrationsPath(projectId, crypto.randomUUID()),
      { method: "POST", cookie: adminCookie },
    );
    expect(missing.status).toBe(404);

    // 404 for a run read through another project of the same tenant.
    const other = await seedProject();
    expect(
      (
        await api(`${runsPath(other.projectId)}/${runId}`, {
          cookie: adminCookie,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api(`${runsPath(other.projectId)}/${runId}/retry`, {
          method: "POST",
          cookie: adminCookie,
        })
      ).status,
    ).toBe(404);

    // 404 across tenants.
    const otherTenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: otherTenantId, name: "Other" });
    const outsider = await makeCookie("tenant_admin", otherTenantId);
    expect(
      (
        await api(calibrationsPath(projectId, cid), {
          method: "POST",
          cookie: outsider.cookie,
        })
      ).status,
    ).toBe(404);
    expect(
      (await api(runsPath(projectId), { cookie: outsider.cookie })).status,
    ).toBe(404);
    expect(
      (
        await api(`${runsPath(projectId)}/${runId}`, {
          cookie: outsider.cookie,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api(`${runsPath(projectId)}/${runId}/retry`, {
          method: "POST",
          cookie: outsider.cookie,
        })
      ).status,
    ).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// POST /api/projects/:id/llm-calibrations/:rid/retry
// ---------------------------------------------------------------------------

describe("calibration retry", () => {
  it("rescues a stale pending item and lets the running run finish", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const { taskId } = await seedGoldenTask(projectId, queryId, { grade: 2 });
    const runId = await seedRun(projectId, cid);
    const itemId = await seedItem(runId, taskId, {
      status: "pending",
      expectedGrade: 2,
      attempts: 2,
    });
    await db
      .update(llmCalibrationItems)
      .set({
        error: "stranded sendBatch",
        updatedAt: new Date(Date.now() - 11 * 60_000),
      })
      .where(eq(llmCalibrationItems.id, itemId));
    stubLlmFetch(() => ({ grade: 2, reason: "stale item rescued" }));

    const retry = await api(`${runsPath(projectId)}/${runId}/retry`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ retried: 1 });

    await waitFor(async () => (await runOf(runId)).status === "done");
    expect((await itemsOf(runId))[0]).toMatchObject({
      status: "done",
      attempts: 1,
      llmGrade: 2,
      correct: 1,
      reason: "stale item rescued",
      error: null,
    });
  });

  it("retries a failed item successfully with attempts reset", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const { taskId } = await seedGoldenTask(projectId, queryId, { grade: 3 });
    const runId = await seedRun(projectId, cid);
    const itemId = await seedItem(runId, taskId, {
      status: "failed",
      expectedGrade: 3,
      attempts: 3,
    });
    await db
      .update(llmCalibrationItems)
      .set({ error: "HTTP 500" })
      .where(eq(llmCalibrationItems.id, itemId));
    stubLlmFetch(() => ({ grade: 3, reason: "failed item rescued" }));

    const retry = await api(`${runsPath(projectId)}/${runId}/retry`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ retried: 1 });

    await waitFor(async () => (await runOf(runId)).status === "done");
    expect((await itemsOf(runId))[0]).toMatchObject({
      status: "done",
      attempts: 1,
      llmGrade: 3,
      correct: 1,
      reason: "failed item rescued",
      error: null,
    });
  });

  it("returns 409 run_not_retryable for a done run", async () => {
    const { projectId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const runId = await seedRun(projectId, cid, { status: "done" });

    const retry = await api(`${runsPath(projectId)}/${runId}/retry`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(retry.status).toBe(409);
    expect(await retry.json()).toEqual({ error: "run_not_retryable" });
  });
});

// ---------------------------------------------------------------------------
// golden consumer messages (direct batch processing)
// ---------------------------------------------------------------------------

describe("golden consumer messages", () => {
  it("acks unknown golden messages without side effects", async () => {
    const { batch, acked, retried } = mockBatch([
      goldenMessage(crypto.randomUUID(), crypto.randomUUID()),
    ]);
    await handleLlmBatch(servicesFor(env as Env), batch);
    expect(acked).toHaveLength(1);
    expect(retried).toEqual([]);
  });

  it("processes an item and finalizes the run; redelivery does not double-write", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const { taskId } = await seedGoldenTask(projectId, queryId, {
      grade: 3,
      title: "Direct Widget",
    });
    const runId = await seedRun(projectId, cid);
    await seedItem(runId, taskId, { expectedGrade: 3 });
    const { calls } = stubLlmFetch(() => ({ grade: 3, reason: "完全相关" }));

    const message = goldenMessage(runId, taskId);
    const first = mockBatch([message]);
    await handleLlmBatch(servicesFor(env as Env), first.batch);
    expect(first.acked).toEqual([taskId]);
    expect(first.retried).toEqual([]);

    const item = (await itemsOf(runId))[0];
    expect(item).toMatchObject({
      status: "done",
      attempts: 1,
      llmGrade: 3,
      correct: 1,
      reason: "完全相关",
      error: null,
    });
    expect((await runOf(runId)).status).toBe("done");

    // Redelivery: the terminal item is not reprocessed — one LLM call total.
    const second = mockBatch([message]);
    await handleLlmBatch(servicesFor(env as Env), second.batch);
    expect(second.acked).toEqual([taskId]);
    expect(second.retried).toEqual([]);
    expect(calls).toHaveLength(1);
    expect((await itemsOf(runId))[0].attempts).toBe(1);
  });

  it("keeps the run running until every item is terminal", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const t1 = await seedGoldenTask(projectId, queryId, {
      grade: 2,
      title: "Widget One",
    });
    const t2 = await seedGoldenTask(projectId, queryId, {
      grade: 2,
      title: "Widget Two",
    });
    const runId = await seedRun(projectId, cid);
    await seedItem(runId, t1.taskId, { expectedGrade: 2 });
    await seedItem(runId, t2.taskId, { expectedGrade: 2 });
    stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    await handleLlmBatch(
      servicesFor(env as Env),
      mockBatch([goldenMessage(runId, t1.taskId)]).batch,
    );
    expect((await runOf(runId)).status).toBe("running");

    await handleLlmBatch(
      servicesFor(env as Env),
      mockBatch([goldenMessage(runId, t2.taskId)]).batch,
    );
    expect((await runOf(runId)).status).toBe("done");
  });

  it("re-attempts run finalization when a terminal item is redelivered", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const { taskId } = await seedGoldenTask(projectId, queryId, { grade: 2 });
    // The crash shape: item already done, run still 'running'.
    const runId = await seedRun(projectId, cid);
    await seedItem(runId, taskId, { status: "done", expectedGrade: 2 });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const { batch, acked } = mockBatch([goldenMessage(runId, taskId)]);
    await handleLlmBatch(servicesFor(env as Env), batch);
    expect(acked).toEqual([taskId]);
    expect(calls).toEqual([]); // no second LLM call
    expect((await runOf(runId)).status).toBe("done");
  });

  it("fails the item llm_config_unavailable when the config is disabled mid-run", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId, { enabled: 0 });
    const { taskId } = await seedGoldenTask(projectId, queryId, { grade: 2 });
    const runId = await seedRun(projectId, cid);
    await seedItem(runId, taskId, { expectedGrade: 2 });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    const { batch, acked, retried } = mockBatch([goldenMessage(runId, taskId)]);
    await handleLlmBatch(servicesFor(env as Env), batch);
    expect(acked).toEqual([taskId]);
    expect(retried).toEqual([]);
    expect(calls).toEqual([]); // the LLM is never called
    const item = (await itemsOf(runId))[0];
    expect(item).toMatchObject({
      status: "failed",
      attempts: 1,
      error: "llm_config_unavailable",
    });
    expect((await runOf(runId)).status).toBe("done");
  });

  it("uses the run's model and prompt snapshots after the live config is patched", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId, {
      model: "calibration-old-model",
      promptTemplate: "CALIBRATION-OLD {{query}} {{title}}",
    });
    const { taskId } = await seedGoldenTask(projectId, queryId, {
      grade: 2,
      title: "Snapshot Widget",
    });
    const runId = await seedRun(projectId, cid, {
      model: "calibration-old-model",
      promptTemplate: "CALIBRATION-OLD {{query}} {{title}}",
    });
    await seedItem(runId, taskId, { expectedGrade: 2 });
    const patched = await api(
      `/api/projects/${projectId}/llm-configs/${cid}`,
      {
        method: "PATCH",
        cookie: adminCookie,
        body: JSON.stringify({
          model: "calibration-live-new-model",
          prompt_template: "CALIBRATION-NEW {{query}} {{title}}",
        }),
      },
    );
    expect(patched.status).toBe(200);
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    await handleLlmBatch(
      servicesFor(env as Env),
      mockBatch([goldenMessage(runId, taskId)]).batch,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].body.model).toBe("calibration-old-model");
    expect(calls[0].body.messages[0].content).toContain("CALIBRATION-OLD");
    expect(calls[0].body.messages[0].content).not.toContain("CALIBRATION-NEW");
    expect(await runOf(runId)).toMatchObject({
      model: "calibration-old-model",
      promptTemplate: "CALIBRATION-OLD {{query}} {{title}}",
      promptVersion: 1,
    });
  });

  it("uses the latest product snapshot for the prompt", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const productId = `gp-${crypto.randomUUID()}`;
    const taskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: taskId,
      projectId,
      queryId,
      productId,
      grade: 2,
      rationale: "黄金题",
      active: 1,
    });
    await db.insert(productSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      productId,
      title: "Old Title",
      fingerprint: `fp-old-${productId}`,
      capturedAt: new Date(Date.now() - 60_000),
    });
    await db.insert(productSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      productId,
      title: "New Title",
      fingerprint: `fp-new-${productId}`,
      capturedAt: new Date(),
    });
    const runId = await seedRun(projectId, cid);
    await seedItem(runId, taskId, { expectedGrade: 2 });
    const { calls } = stubLlmFetch(() => ({ grade: 2, reason: "相关" }));

    await handleLlmBatch(
      servicesFor(env as Env),
      mockBatch([goldenMessage(runId, taskId)]).batch,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].body.messages[0].content).toContain("New Title");
    expect(calls[0].body.messages[0].content).not.toContain("Old Title");
  });

  it("retries the message on systemic D1 errors without touching the item", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const { taskId } = await seedGoldenTask(projectId, queryId, { grade: 2 });
    const runId = await seedRun(projectId, cid);
    await seedItem(runId, taskId, { expectedGrade: 2 });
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

    const { batch, acked, retried } = mockBatch([goldenMessage(runId, taskId)]);
    await handleLlmBatch(servicesFor({ ...env, DB: brokenDb } as Env), batch);

    expect(acked).toEqual([]);
    expect(retried).toEqual([taskId]);
    expect(calls).toEqual([]);
    // The item row is untouched: still pending, no attempt recorded.
    expect((await itemsOf(runId))[0]).toMatchObject({
      status: "pending",
      attempts: 0,
      error: null,
    });
    errorSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// calibration metrics (confidence, weighted kappa, ECE, confidence gate)
// ---------------------------------------------------------------------------

describe("calibration metrics", () => {
  it("stores confidence and derives kappa, ECE and the gate when a run completes", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    // Six items on the default 4-level scale. One mistake (expected 1,
    // answered 2). ECE sample: each item sits alone in its confidence
    // bucket, so ECE = mean |correct - confidence| = 3.0 / 6 = 0.5.
    // Weighted kappa over [0,0],[0,0],[1,1],[1,2],[2,2],[3,3] with
    // maxGrade 3 = 19/22 (hand-computed, see the task report).
    const specs = [
      { title: "Metric Widget A", expected: 0, model: 0, confidence: 0.2 },
      { title: "Metric Widget B", expected: 0, model: 0, confidence: 0.3 },
      { title: "Metric Widget C", expected: 1, model: 1, confidence: 0.4 },
      { title: "Metric Widget D", expected: 1, model: 2, confidence: 0.6 },
      { title: "Metric Widget E", expected: 2, model: 2, confidence: 0.8 },
      { title: "Metric Widget F", expected: 3, model: 3, confidence: 0.9 },
    ];
    const seeded: Array<{
      taskId: string;
      title: string;
      expected: number;
      model: number;
      confidence: number;
    }> = [];
    for (const spec of specs) {
      const { taskId } = await seedGoldenTask(projectId, queryId, {
        grade: spec.expected,
        title: spec.title,
      });
      seeded.push({ taskId, ...spec });
    }
    const runId = await seedRun(projectId, cid);
    for (const task of seeded) {
      await seedItem(runId, task.taskId, { expectedGrade: task.expected });
    }
    stubLlmFetch(({ content }) => {
      const task = seeded.find((t) => content.includes(t.title));
      if (!task) throw new Error(`unexpected prompt: ${content}`);
      return {
        grade: task.model,
        reason: `graded ${task.title}`,
        confidence: task.confidence,
      };
    });

    await handleLlmBatch(
      servicesFor(env as Env),
      mockBatch(seeded.map((t) => goldenMessage(runId, t.taskId))).batch,
    );

    const run = await runOf(runId);
    expect(run.status).toBe("done");
    expect(run.kappa).toBeCloseTo(19 / 22, 10);
    expect(run.ece).toBeCloseTo(0.5, 10);
    expect(run.confidenceGate).toBe(0);

    // The model's confidence is stored per item.
    const items = await itemsOf(runId);
    expect(
      items.map((i) => i.confidence).sort((a, b) => (a ?? -1) - (b ?? -1)),
    ).toEqual([0.2, 0.3, 0.4, 0.6, 0.8, 0.9]);

    // List: the new run fields are serialized.
    const list = await api(runsPath(projectId), { cookie: adminCookie });
    const { runs } = (await list.json()) as {
      runs: Array<Record<string, unknown>>;
    };
    const row = runs.find((r) => r.id === runId)!;
    expect(row).toMatchObject({ confidence_gate: 0 });
    expect(row.kappa).toBeCloseTo(19 / 22, 10);
    expect(row.ece).toBeCloseTo(0.5, 10);

    // Detail: per-grade accuracy alongside the run fields.
    const detail = await api(`${runsPath(projectId)}/${runId}`, {
      cookie: adminCookie,
    });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      run: Record<string, unknown>;
      per_grade: unknown[];
    };
    expect(body.run).toMatchObject({
      id: runId,
      status: "done",
      confidence_gate: 0,
    });
    expect(body.run.kappa).toBeCloseTo(19 / 22, 10);
    expect(body.run.ece).toBeCloseTo(0.5, 10);
    expect(body.per_grade).toEqual([
      { grade: 0, total: 2, correct: 2, accuracy: 1 },
      { grade: 1, total: 2, correct: 1, accuracy: 0.5 },
      { grade: 2, total: 1, correct: 1, accuracy: 1 },
      { grade: 3, total: 1, correct: 1, accuracy: 1 },
    ]);
  });

  it("passes the confidence gate when ECE is under the threshold", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    // Five answers at confidence 0.1 with one correct: bucket accuracy 0.2
    // vs mean confidence 0.1 → ECE 0.1, which passes the 0.15 gate.
    const models = [2, 3, 3, 3, 3];
    const seeded: Array<{ taskId: string; title: string; model: number }> = [];
    for (let i = 0; i < models.length; i++) {
      const title = `Gate Widget ${i}`;
      const { taskId } = await seedGoldenTask(projectId, queryId, {
        grade: 2,
        title,
      });
      seeded.push({ taskId, title, model: models[i] });
    }
    const runId = await seedRun(projectId, cid);
    for (const task of seeded) {
      await seedItem(runId, task.taskId, { expectedGrade: 2 });
    }
    stubLlmFetch(({ content }) => {
      const task = seeded.find((t) => content.includes(t.title));
      if (!task) throw new Error(`unexpected prompt: ${content}`);
      return { grade: task.model, reason: "gate", confidence: 0.1 };
    });

    await handleLlmBatch(
      servicesFor(env as Env),
      mockBatch(seeded.map((t) => goldenMessage(runId, t.taskId))).batch,
    );

    const run = await runOf(runId);
    expect(run.status).toBe("done");
    expect(run.ece).toBeCloseTo(0.1, 10);
    expect(run.confidenceGate).toBe(1);
  });

  it("leaves ECE and the gate null for legacy items without confidence", async () => {
    const { projectId, queryId } = await seedProject();
    const cid = await makeLlmConfig(projectId);
    const expected = [0, 1, 2, 3, 2, 1];
    const seeded: Array<{ taskId: string }> = [];
    for (let i = 0; i < expected.length; i++) {
      const { taskId } = await seedGoldenTask(projectId, queryId, {
        grade: expected[i],
        title: `Legacy Widget ${i}`,
      });
      seeded.push({ taskId });
    }
    const runId = await seedRun(projectId, cid);
    for (let i = 0; i < seeded.length; i++) {
      await seedItem(runId, seeded[i].taskId, {
        status: "done",
        expectedGrade: expected[i],
      });
    }

    // A redelivered terminal item re-attempts run finalization without an
    // LLM call — the old run still completes, just without confidence data.
    await handleLlmBatch(
      servicesFor(env as Env),
      mockBatch([goldenMessage(runId, seeded[0].taskId)]).batch,
    );

    const run = await runOf(runId);
    expect(run.status).toBe("done");
    expect(run.kappa).not.toBeNull();
    expect(run.ece).toBeNull();
    expect(run.confidenceGate).toBeNull();
  });
});
