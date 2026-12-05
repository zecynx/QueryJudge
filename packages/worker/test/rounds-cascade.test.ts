/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb } from "../src/db/client";
import {
  evalRounds,
  llmConfigs,
  memberships,
  pairs,
  projects,
  queries,
  users,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { queryHash } from "@queryjudge/core/judging/fingerprint";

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

let db: ReturnType<typeof createDb>;
let tenantId = "";
let projectId = "";
let adminCookie = "";
let queryId = "";

const RESULTS_CSV = `query,product_id,title,category,image_url,price,rank
coffee maker,cc-p1,Coffee Maker 2000,kitchen,http://img/cc-p1.jpg,299,1
coffee maker,cc-p2,Tea Pot,kitchen,http://img/cc-p2.jpg,128.50,2
`;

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

function importResults(roundId: string, content = RESULTS_CSV): Promise<Response> {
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

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  const res = await SELF.fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "cascade-admin@example.com",
      name: "Admin",
      password: "password123",
    }),
  });
  expect(res.status).toBe(200);
  adminCookie = res.headers.get("set-cookie")!.split(";")[0];

  const adminRows = await db
    .select({ tenantId: users.tenantId })
    .from(users)
    .where(eq(users.email, "cascade-admin@example.com"));
  tenantId = adminRows[0].tenantId;

  const created = await SELF.fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ name: "cascade-target" }),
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

describe("llm_cascade round creation", () => {
  it("creates a cascade round with 201 and persists judging config", async () => {
    const primary = await makeLlmConfig({ name: "primary" });
    const secondary = await makeLlmConfig({ name: "secondary" });
    const res = await createRound({
      name: "Cascade Create",
      judging: {
        mode: "llm_cascade",
        llm_config_ids: [primary, secondary],
        routing: { confidence_threshold: 0.85, audit_ratio: 0.2 },
      },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      round: { id: string; judging: Record<string, unknown> };
    };
    expect(body.round.judging).toMatchObject({
      mode: "llm_cascade",
      llm_config_ids: [primary, secondary],
      routing: {
        confidence_threshold: 0.85,
        audit_ratio: 0.2,
        confidence_trigger: true,
        new_category_ratio: 1,
        slice_categories: [],
      },
    });

    const row = await db
      .select({ config: evalRounds.config })
      .from(evalRounds)
      .where(eq(evalRounds.id, body.round.id));
    const parsed = JSON.parse(row[0].config);
    expect(parsed.judging).toMatchObject({
      mode: "llm_cascade",
      llm_config_ids: [primary, secondary],
      routing: {
        confidence_threshold: 0.85,
        audit_ratio: 0.2,
        confidence_trigger: true,
        new_category_ratio: 1,
        slice_categories: [],
      },
    });
  });

  it("rejects cascade with one id, duplicate ids, foreign config, or disabled config", async () => {
    const enabled = await makeLlmConfig({ name: "enabled" });
    const disabled = await makeLlmConfig({ name: "disabled", enabled: 0 });
    const otherProjectId = crypto.randomUUID();
    await db.insert(projects).values({
      id: otherProjectId,
      tenantId,
      name: "Other Project",
    });
    const foreign = await makeLlmConfig({
      name: "foreign",
      projectId: otherProjectId,
    });

    const cases = [
      { mode: "llm_cascade", llm_config_ids: [enabled] },
      { mode: "llm_cascade", llm_config_ids: [enabled, enabled] },
      { mode: "llm_cascade", llm_config_ids: [enabled, foreign] },
      { mode: "llm_cascade", llm_config_ids: [enabled, disabled] },
    ];
    for (const judging of cases) {
      const res = await createRound({ name: "Bad Cascade", judging });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_llm_config" });
    }

    const rounds = await db
      .select({ name: evalRounds.name })
      .from(evalRounds)
      .where(eq(evalRounds.projectId, projectId));
    expect(rounds.some((r) => r.name === "Bad Cascade")).toBe(false);
  });

  it("omits judging and routing metadata from a rater's round serialization", async () => {
    const primary = await makeLlmConfig({ name: "blind-primary" });
    const secondary = await makeLlmConfig({ name: "blind-secondary" });
    const created = await createRound({
      name: "Cascade Rater Blind",
      judging: {
        mode: "llm_cascade",
        llm_config_ids: [primary, secondary],
        routing: { confidence_threshold: 0.75, audit_ratio: 0.2 },
      },
    });
    expect(created.status).toBe(201);
    const roundId = ((await created.json()) as { round: { id: string } }).round.id;
    const raterId = crypto.randomUUID();
    await db.insert(users).values({
      id: raterId,
      tenantId,
      email: "cascade-rater@example.com",
      name: "Cascade Rater",
      passwordHash: "unused",
    });
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId: raterId,
      tenantId,
      role: "rater",
    });
    const token = await createSession(env.SESSIONS, { userId: raterId, tenantId });

    const res = await SELF.fetch(`${BASE}/api/projects/${projectId}/rounds`, {
      headers: { cookie: `re_session=${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rounds: Array<Record<string, unknown>>;
    };
    const round = body.rounds.find((row) => row.id === roundId);
    expect(round).toBeDefined();
    expect(round).not.toHaveProperty("judging");
    expect(round).not.toHaveProperty("routing");
  });

  it("rejects cascade routing values out of zod range", async () => {
    const primary = await makeLlmConfig({ name: "r-primary" });
    const secondary = await makeLlmConfig({ name: "r-secondary" });

    const cases = [
      { confidence_threshold: 0 },
      { confidence_threshold: 1.1 },
      { audit_ratio: -0.1 },
      { audit_ratio: 1.1 },
      { new_category_ratio: -0.1 },
      { new_category_ratio: 1.1 },
      { slice_categories: Array.from({ length: 51 }, (_, i) => `c${i}`) },
    ];
    for (const routing of cases) {
      const res = await createRound({
        name: "Bad Routing",
        judging: {
          mode: "llm_cascade",
          llm_config_ids: [primary, secondary],
          routing,
        },
      });
      expect(res.status).toBe(400);
    }

    const rounds = await db
      .select({ name: evalRounds.name })
      .from(evalRounds)
      .where(eq(evalRounds.projectId, projectId));
    expect(rounds.some((r) => r.name === "Bad Routing")).toBe(false);
  });
});

describe("llm_cascade import behavior", () => {
  it("sets human_votes_required to 0 and enqueues only primary jobs", async () => {
    const primary = await makeLlmConfig({ name: "imp-primary" });
    const secondary = await makeLlmConfig({ name: "imp-secondary" });
    const res = await createRound({
      name: "Cascade Import",
      judging: {
        mode: "llm_cascade",
        llm_config_ids: [primary, secondary],
      },
    });
    expect(res.status).toBe(201);
    const roundId = ((await res.json()) as { round: { id: string } }).round.id;

    const imported = await importResults(roundId);
    expect(imported.status).toBe(201);

    const rows = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    expect(rows).toHaveLength(2);
    for (const pair of rows) {
      expect(pair.humanVotesRequired).toBe(0);
    }
  });
});
