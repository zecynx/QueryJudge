/// <reference types="@cloudflare/vitest-pool-workers/types" />
// Route-level degradation contracts for deployments without optional queue
// bindings (Review Focus 2). The routes must answer 503
// `{ error: "queue_not_configured" }` before writing any rows, and the
// services adapter must map absent bindings to undefined ports.
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServices } from "../src/adapters/cloudflare/services";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  fetchJobs,
  goldenTasks,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  llmJobs,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  searchSources,
  tenants,
  users,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { app } from "../src/index";
import { queryHash } from "@queryjudge/core/judging/fingerprint";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      MASTER_KEY: string;
      SEARCH_FETCH?: Queue;
      LLM_ANNOTATE?: Queue;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "https://example.com";

let db: DrizzleDb;
let tenantId = "";
let projectId = "";
let cookie = "";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as unknown as Env);
});

/** Fresh tenant + tenant admin + project for each test. */
beforeEach(async () => {
  tenantId = crypto.randomUUID();
  projectId = crypto.randomUUID();
  const userId = crypto.randomUUID();

  await db.insert(tenants).values({ id: tenantId, name: "t" });
  await db.insert(users).values({
    id: userId,
    tenantId,
    email: `${userId}@example.com`,
    name: "Admin",
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId,
    role: "tenant_admin",
  });
  await db.insert(projects).values({
    id: projectId,
    tenantId,
    name: "p",
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId });
  cookie = `re_session=${token}`;
});

/** Calls the app directly so each request can override bindings (SELF.fetch
 *  cannot vary the env per request). */
async function request(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
  bindings: Record<string, unknown> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (init.cookie) headers.cookie = init.cookie;
  return await app.request(
    `${BASE}${path}`,
    {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    { ...env, ...bindings } as Record<string, unknown>,
  );
}

async function addQuery(): Promise<string> {
  const id = crypto.randomUUID();
  const text = `query-${id}`;
  await db.insert(queries).values({
    id,
    projectId,
    text,
    hash: queryHash(text),
  });
  return id;
}

async function addSearchSource(): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(searchSources).values({
    id,
    projectId,
    name: "source",
    type: "generic",
    endpoint: "https://search.example.com",
    authConfig: "{}",
    requestTpl: "{}",
    responseMap: "{}",
  });
  return id;
}

async function addRound(status: "draft" | "collecting" | "rating"): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(evalRounds).values({ id, projectId, name: "round", status });
  return id;
}

async function addLlmConfig(): Promise<string> {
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
  });
  return id;
}

async function addGoldenTask(queryId: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id,
    projectId,
    queryId,
    productId: `golden-${crypto.randomUUID()}`,
    grade: 2,
    rationale: "golden",
  });
  return id;
}

/** Round + pair + config + failed LLM job, the minimum a retry needs. */
async function seedFailedLlmJob(): Promise<{ roundId: string; llmConfigId: string }> {
  const queryId = await addQuery();
  const llmConfigId = await addLlmConfig();
  const roundId = await addRound("rating");

  const productId = `p-${crypto.randomUUID()}`;
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: "Product",
    fingerprint: `fp-${productId}`,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId,
    snapshotId,
    rank: 1,
  });
  await db.insert(llmJobs).values({
    id: crypto.randomUUID(),
    roundId,
    pairId,
    llmConfigId,
    status: "failed",
    attempts: 3,
    promptVersion: 1,
  });
  return { roundId, llmConfigId };
}

describe("missing SEARCH_FETCH binding", () => {
  it("round creation with a search source returns 503 queue_not_configured", async () => {
    const sourceId = await addSearchSource();
    const res = await request(
      `/api/projects/${projectId}/rounds`,
      {
        method: "POST",
        cookie,
        body: { name: "round", search_source_id: sourceId },
      },
      { SEARCH_FETCH: undefined },
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "queue_not_configured" });
  });

  it("fetch retry returns 503 queue_not_configured", async () => {
    const queryId = await addQuery();
    const roundId = await addRound("collecting");
    await db.insert(fetchJobs).values({
      id: crypto.randomUUID(),
      roundId,
      queryId,
      status: "failed",
      attempts: 3,
    });

    const res = await request(
      `/api/rounds/${roundId}/fetch/retry`,
      { method: "POST", cookie },
      { SEARCH_FETCH: undefined },
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "queue_not_configured" });
  });
});

describe("missing LLM_ANNOTATE binding", () => {
  it("llm retry returns 503 queue_not_configured", async () => {
    const { roundId } = await seedFailedLlmJob();

    const res = await request(
      `/api/rounds/${roundId}/annotate/retry`,
      { method: "POST", cookie },
      { LLM_ANNOTATE: undefined },
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "queue_not_configured" });
  });

  it("calibration create returns 503 queue_not_configured", async () => {
    const queryId = await addQuery();
    const llmConfigId = await addLlmConfig();
    await addGoldenTask(queryId);

    const res = await request(
      `/api/projects/${projectId}/llm-configs/${llmConfigId}/calibrations`,
      { method: "POST", cookie },
      { LLM_ANNOTATE: undefined },
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "queue_not_configured" });
  });

  it("calibration retry returns 503 queue_not_configured", async () => {
    const queryId = await addQuery();
    const llmConfigId = await addLlmConfig();
    const goldenTaskId = await addGoldenTask(queryId);

    const runId = crypto.randomUUID();
    await db.insert(llmCalibrationRuns).values({
      id: runId,
      projectId,
      llmConfigId,
      status: "running",
      promptVersion: 1,
      model: "gpt-test",
      promptTemplate: "tpl",
    });
    await db.insert(llmCalibrationItems).values({
      id: crypto.randomUUID(),
      runId,
      goldenTaskId,
      status: "failed",
      attempts: 3,
      expectedGrade: 2,
    });

    const res = await request(
      `/api/projects/${projectId}/llm-calibrations/${runId}/retry`,
      { method: "POST", cookie },
      { LLM_ANNOTATE: undefined },
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "queue_not_configured" });
  });
});

describe("buildServices optional bindings", () => {
  it("maps both queue ports to undefined when their bindings are absent", () => {
    const services = buildServices({
      ...env,
      SEARCH_FETCH: undefined,
      LLM_ANNOTATE: undefined,
    } as unknown as Env);

    expect(services.queues.searchFetch).toBeUndefined();
    expect(services.queues.llmAnnotate).toBeUndefined();
  });

  it("reads MASTER_KEY from the bindings (sentinel, not the test env)", () => {
    const services = buildServices({
      ...env,
      MASTER_KEY: "sentinel",
    } as unknown as Env);

    expect(services.config.masterKey).toBe("sentinel");
  });
});
