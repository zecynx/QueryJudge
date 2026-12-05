/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type Database } from "../src/db/client";
import {
  auditLogs,
  evalRounds,
  judgments,
  llmConfigs,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
  users,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import {
  checkLlmBreaker,
  type LlmBreakerConfig,
} from "@queryjudge/core/judging/breaker";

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

interface ProjectCtx {
  projectId: string;
  queryId: string;
}

const BASE = "http://example.com";

let db: Database;
let tenantId = "";
let tick = 1_700_000_000_000;

function nextInstant(): Date {
  tick += 60_000;
  return new Date(tick);
}

async function makeProject(
  name: string,
  qcConfig: Record<string, unknown> = {},
): Promise<ProjectCtx> {
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({
    id: projectId,
    tenantId,
    name,
    qcConfig: JSON.stringify(qcConfig),
  });
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: `query-${name}`,
    hash: `hash-${projectId}`,
  });
  return { projectId, queryId };
}

async function makeRound(
  ctx: ProjectCtx,
  name: string,
  config: Record<string, unknown> = {},
): Promise<string> {
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId,
    projectId: ctx.projectId,
    name,
    status: "rating",
    config: JSON.stringify(config),
  });
  return roundId;
}

async function makePair(
  ctx: ProjectCtx,
  roundId: string,
  productId: string,
  status: "finalized" | "arbitration" = "finalized",
) {
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId: ctx.projectId,
    productId,
    title: `Product ${productId}`,
    fingerprint: `fp-${productId}`,
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId: ctx.queryId,
    productId,
    snapshotId,
    rank: 1,
    status,
  });
  return pairId;
}

async function makeLlmConfig(projectId: string, name: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id,
    projectId,
    name,
    provider: "workers_ai",
    model: "test-model",
    promptTemplate: "Grade this product",
  });
  return id;
}

async function makeArbitrator(email: string) {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email,
    name: email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId,
    role: "arbitrator",
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId });
  return { userId, cookie: `re_session=${token}` };
}

function arbitrate(cookie: string, pairId: string, grade: number): Promise<Response> {
  return SELF.fetch(`${BASE}/api/arbitration/${pairId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify({ grade, reason: "arbitration verdict" }),
  });
}

async function addJudgment(
  pairId: string,
  source: "llm" | "arbitration",
  grade: number,
  createdAt: Date,
  llmConfigId?: string,
): Promise<void> {
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    source,
    grade,
    llmConfigId: llmConfigId ?? null,
    createdAt,
  });
}

async function addArbitratedLlmVote(
  ctx: ProjectCtx,
  roundId: string,
  llmConfigId: string,
  productId: string,
  llmGrade: number,
  arbitrationGrade: number,
): Promise<string> {
  const pairId = await makePair(ctx, roundId, productId);
  await addJudgment(pairId, "llm", llmGrade, nextInstant(), llmConfigId);
  await addJudgment(pairId, "arbitration", arbitrationGrade, nextInstant());
  return pairId;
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

async function makeOverturnScenario(
  name: string,
  action: LlmBreakerConfig["action"],
) {
  const ctx = await makeProject(name, {
    llmBreaker: { windowSize: 1, maxOverturnRate: 0.3, action },
  });
  const primaryId = await makeLlmConfig(ctx.projectId, `${name}-primary`);
  const secondaryId = await makeLlmConfig(ctx.projectId, `${name}-secondary`);
  const roundId = await makeRound(ctx, `${name}-round`, {
    judging: { mode: "llm_panel", llm_config_ids: [primaryId, secondaryId] },
  });
  const pairId = await makePair(ctx, roundId, `${name}-pair`, "arbitration");
  await addJudgment(pairId, "llm", 1, nextInstant(), primaryId);
  await addJudgment(pairId, "llm", 2, nextInstant(), secondaryId);
  const arbitrator = await makeArbitrator(`${crypto.randomUUID()}@example.com`);
  return { ctx, primaryId, secondaryId, roundId, pairId, arbitrator };
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "LLM Breaker Tenant" });
});

describe("checkLlmBreaker", () => {
  it("triggers when the latest window reaches maxOverturnRate", async () => {
    const ctx = await makeProject("Breaker Threshold");
    const roundId = await makeRound(ctx, "threshold");
    const configId = await makeLlmConfig(ctx.projectId, "threshold-model");
    await addArbitratedLlmVote(ctx, roundId, configId, "bt1", 1, 0);
    await addArbitratedLlmVote(ctx, roundId, configId, "bt2", 2, 2);

    expect(
      await checkLlmBreaker(db, ctx.projectId, configId, {
        windowSize: 2,
        maxOverturnRate: 0.5,
        action: "alert",
      }),
    ).toEqual({ triggered: true, overturned: 1, total: 2 });
  });

  it("counts only the most recent windowSize arbitrated pairs", async () => {
    const ctx = await makeProject("Breaker Latest Window");
    const roundId = await makeRound(ctx, "latest-window");
    const configId = await makeLlmConfig(ctx.projectId, "window-model");
    await addArbitratedLlmVote(ctx, roundId, configId, "bw-old-1", 1, 0);
    await addArbitratedLlmVote(ctx, roundId, configId, "bw-old-2", 1, 0);
    await addArbitratedLlmVote(ctx, roundId, configId, "bw-new-1", 2, 2);
    await addArbitratedLlmVote(ctx, roundId, configId, "bw-new-2", 3, 3);

    expect(
      await checkLlmBreaker(db, ctx.projectId, configId, {
        windowSize: 2,
        maxOverturnRate: 0.3,
        action: "alert",
      }),
    ).toEqual({ triggered: false, overturned: 0, total: 2 });
  });

  it("does not trigger before windowSize arbitrated votes exist", async () => {
    const ctx = await makeProject("Breaker Small Sample");
    const roundId = await makeRound(ctx, "small-sample");
    const configId = await makeLlmConfig(ctx.projectId, "small-sample-model");
    await addArbitratedLlmVote(ctx, roundId, configId, "bs1", 1, 0);
    await addArbitratedLlmVote(ctx, roundId, configId, "bs2", 2, 0);

    expect(
      await checkLlmBreaker(db, ctx.projectId, configId, {
        windowSize: 3,
        maxOverturnRate: 0.3,
        action: "suspend",
      }),
    ).toEqual({ triggered: false, overturned: 2, total: 2 });
  });

  it("scopes arbitration reads to first-vote pairs for the target config", async () => {
    const ctx = await makeProject("Breaker Scoped Arbitration");
    const roundId = await makeRound(ctx, "scoped-arbitration");
    const targetId = await makeLlmConfig(ctx.projectId, "target-model");
    const unrelatedId = await makeLlmConfig(ctx.projectId, "unrelated-model");
    await addArbitratedLlmVote(ctx, roundId, targetId, "target", 1, 0);
    const unrelatedPair = await makePair(ctx, roundId, "unrelated");
    await addJudgment(unrelatedPair, "llm", 3, nextInstant(), unrelatedId);
    await addJudgment(unrelatedPair, "arbitration", 0, nextInstant());
    const queries: string[] = [];
    const scopedDb = createDb({ ...env, DB: dbWithQueryLog(queries) } as Env);

    await expect(
      checkLlmBreaker(scopedDb, ctx.projectId, targetId, {
        windowSize: 1,
        maxOverturnRate: 0.3,
        action: "alert",
      }),
    ).resolves.toEqual({ triggered: true, overturned: 1, total: 1 });
    expect(queries).toHaveLength(1);
    // Structural performance contract: arbitration rows join through the
    // target config's first-vote CTE instead of an OR over project history.
    expect(queries[0]).toContain("WITH \"first_votes\"");
    expect(queries[0]).toContain(
      'INNER JOIN "first_votes" ON "first_votes"."pair_id" = "arbitration"."pair_id"',
    );
  });

  it("keeps first-vote/latest-arbitration semantics for repeated pair history", async () => {
    const ctx = await makeProject("Breaker Repeated History");
    const roundId = await makeRound(ctx, "repeated-history");
    const configId = await makeLlmConfig(ctx.projectId, "history-model");
    const pairId = await makePair(ctx, roundId, "history-pair");
    await addJudgment(pairId, "llm", 1, nextInstant(), configId);
    await addJudgment(pairId, "llm", 3, nextInstant(), configId);
    await addJudgment(pairId, "arbitration", 0, nextInstant());
    await addJudgment(pairId, "arbitration", 1, nextInstant());

    await expect(
      checkLlmBreaker(db, ctx.projectId, configId, {
        windowSize: 1,
        maxOverturnRate: 0.3,
        action: "alert",
      }),
    ).resolves.toEqual({ triggered: false, overturned: 0, total: 1 });
  });
});

describe("arbitration LLM breaker integration", () => {
  it("writes llm_breaker.alert after a ruling overturns an LLM vote", async () => {
    const scenario = await makeOverturnScenario("Alert Integration", "alert");
    const response = await arbitrate(
      scenario.arbitrator.cookie,
      scenario.pairId,
      2,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "arbitrated" });

    const rows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.projectId, scenario.ctx.projectId),
          eq(auditLogs.action, "llm_breaker.alert"),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      userId: scenario.arbitrator.userId,
      entity: "llm_config",
      entityId: scenario.primaryId,
    });
    expect(JSON.parse(rows[0].detail!)).toMatchObject({ overturned: 1, total: 1 });

    const config = await db
      .select({ enabled: llmConfigs.enabled })
      .from(llmConfigs)
      .where(eq(llmConfigs.id, scenario.primaryId));
    expect(config[0].enabled).toBe(1);
  });

  it("disables the config and writes llm_breaker.suspend when action is suspend", async () => {
    const scenario = await makeOverturnScenario("Suspend Integration", "suspend");
    const response = await arbitrate(
      scenario.arbitrator.cookie,
      scenario.pairId,
      2,
    );
    expect(response.status).toBe(200);

    const config = await db
      .select({ enabled: llmConfigs.enabled })
      .from(llmConfigs)
      .where(eq(llmConfigs.id, scenario.primaryId));
    expect(config[0].enabled).toBe(0);
    const secondary = await db
      .select({ enabled: llmConfigs.enabled })
      .from(llmConfigs)
      .where(eq(llmConfigs.id, scenario.secondaryId));
    expect(secondary[0].enabled).toBe(1);

    const rows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.projectId, scenario.ctx.projectId),
          eq(auditLogs.action, "llm_breaker.suspend"),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entity: "llm_config",
      entityId: scenario.primaryId,
      userId: scenario.arbitrator.userId,
    });
  });

  it("keeps the committed ruling successful and continues after one config fails", async () => {
    const scenario = await makeOverturnScenario("Failure Integration", "suspend");
    // Make the ruling overturn both configs; the primary vote is oldest and
    // therefore its breaker processing runs first.
    await db
      .update(judgments)
      .set({ grade: 0 })
      .where(
        and(
          eq(judgments.pairId, scenario.pairId),
          eq(judgments.llmConfigId, scenario.secondaryId),
        ),
      );
    const triggerName = `fail_breaker_${scenario.primaryId.replaceAll("-", "")}`;
    await env.DB.prepare(`
      CREATE TRIGGER "${triggerName}"
      BEFORE UPDATE OF "enabled" ON "llm_configs"
      WHEN "old"."id" = '${scenario.primaryId}' AND "new"."enabled" = 0
      BEGIN
        SELECT RAISE(ABORT, 'forced breaker suspend failure');
      END
    `).run();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const response = await arbitrate(
        scenario.arbitrator.cookie,
        scenario.pairId,
        2,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ result: "arbitrated" });

      const pair = await db
        .select({ status: pairs.status })
        .from(pairs)
        .where(eq(pairs.id, scenario.pairId));
      expect(pair[0].status).toBe("finalized");
      const ruling = await db
        .select({ id: judgments.id })
        .from(judgments)
        .where(
          and(
            eq(judgments.pairId, scenario.pairId),
            eq(judgments.source, "arbitration"),
            eq(judgments.grade, 2),
          ),
        );
      expect(ruling).toHaveLength(1);

      const primary = await db
        .select({ enabled: llmConfigs.enabled })
        .from(llmConfigs)
        .where(eq(llmConfigs.id, scenario.primaryId));
      expect(primary[0].enabled).toBe(1);
      const secondary = await db
        .select({ enabled: llmConfigs.enabled })
        .from(llmConfigs)
        .where(eq(llmConfigs.id, scenario.secondaryId));
      expect(secondary[0].enabled).toBe(0);

      const audits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.projectId, scenario.ctx.projectId),
            eq(auditLogs.action, "llm_breaker.suspend"),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0].entityId).toBe(scenario.secondaryId);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
      await env.DB.prepare(`DROP TRIGGER IF EXISTS "${triggerName}"`).run();
    }
  });
});
