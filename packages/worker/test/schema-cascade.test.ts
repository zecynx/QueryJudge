/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  evalRounds,
  goldenTasks,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmCascadeRoutings,
  llmConfigs,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
  users,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";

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

let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as unknown as Env);
});

async function seedScope() {
  const tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Cascade Tenant" });
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email: `${userId}@example.com`,
    name: "Judge",
    passwordHash: "hash",
  });
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "CP" });
  return { tenantId, userId, projectId };
}

async function seedPair(projectId: string) {
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "q",
    hash: "h",
  });
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({ id: roundId, projectId, name: "R" });
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId: "p1",
    title: "T",
    fingerprint: "fp",
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId: "p1",
    snapshotId,
    rank: 1,
  });
  return { pairId, roundId, queryId, snapshotId };
}

describe("cascade schema", () => {
  it("inserts and reads back an llm_cascade_routings row", async () => {
    const { projectId } = await seedScope();
    const { pairId, roundId } = await seedPair(projectId);

    const routingId = crypto.randomUUID();
    await db.insert(llmCascadeRoutings).values({
      id: routingId,
      pairId,
      roundId,
      decision: "finalize_single",
      triggers: JSON.stringify([{ jobId: "job-1", grade: 2 }]),
      primaryConfidence: 0.92,
      secondaryJobId: "job-2",
      note: "primary confident enough",
    });

    const row = await db
      .select()
      .from(llmCascadeRoutings)
      .where(eq(llmCascadeRoutings.id, routingId));
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      id: routingId,
      pairId,
      roundId,
      decision: "finalize_single",
      triggers: JSON.stringify([{ jobId: "job-1", grade: 2 }]),
      primaryConfidence: 0.92,
      secondaryJobId: "job-2",
      note: "primary confident enough",
    });
    expect(row[0].createdAt).toBeInstanceOf(Date);
  });

  it("enforces unique pair_id on llm_cascade_routings", async () => {
    const { projectId } = await seedScope();
    const { pairId, roundId } = await seedPair(projectId);

    await db.insert(llmCascadeRoutings).values({
      id: crypto.randomUUID(),
      pairId,
      roundId,
      decision: "finalize_single",
    });

    const insert = () =>
      db.insert(llmCascadeRoutings).values({
        id: crypto.randomUUID(),
        pairId,
        roundId,
        decision: "escalate",
      });
    await expect(insert()).rejects.toThrow();
  });

  it("defaults triggers to an empty JSON array and allows nullable provenance", async () => {
    const { projectId } = await seedScope();
    const { pairId, roundId } = await seedPair(projectId);

    const routingId = crypto.randomUUID();
    await db.insert(llmCascadeRoutings).values({
      id: routingId,
      pairId,
      roundId,
      decision: "escalate",
    });

    const row = await db
      .select()
      .from(llmCascadeRoutings)
      .where(eq(llmCascadeRoutings.id, routingId));
    expect(row[0]).toMatchObject({
      triggers: "[]",
      primaryConfidence: null,
      secondaryJobId: null,
      note: null,
    });
  });

  it("enforces llm_cascade_routings.pair_id as a foreign key", async () => {
    const { projectId } = await seedScope();
    const { roundId } = await seedPair(projectId);

    await expect(
      db.insert(llmCascadeRoutings).values({
        id: crypto.randomUUID(),
        pairId: crypto.randomUUID(),
        roundId,
        decision: "escalate",
      }),
    ).rejects.toThrow();
  });

  it("indexes the calibration confidence-gate lookup", async () => {
    const indexes = await env.DB.prepare(
      "PRAGMA index_list('llm_calibration_runs')",
    ).all<{ name: string }>();
    const gateIndex = indexes.results.find(
      (row) => row.name === "llm_calibration_runs_gate_lookup_idx",
    );
    expect(gateIndex).toBeDefined();

    const columns = await env.DB.prepare(
      "PRAGMA index_info('llm_calibration_runs_gate_lookup_idx')",
    ).all<{ name: string; seqno: number }>();
    expect(columns.results.sort((a, b) => a.seqno - b.seqno).map((row) => row.name)).toEqual([
      "llm_config_id",
      "status",
      "model",
      "prompt_version",
      "created_at",
    ]);
  });

  it("writes and reads back judgments.confidence as nullable", async () => {
    const { userId, projectId } = await seedScope();
    const { pairId } = await seedPair(projectId);

    const withConfidence = crypto.randomUUID();
    await db.insert(judgments).values({
      id: withConfidence,
      pairId,
      source: "llm",
      grade: 2,
      reason: "confident",
      confidence: 0.95,
    });

    const withoutConfidence = crypto.randomUUID();
    await db.insert(judgments).values({
      id: withoutConfidence,
      pairId,
      source: "llm",
      grade: 2,
      reason: "unsure",
    });

    const withRow = await db
      .select()
      .from(judgments)
      .where(eq(judgments.id, withConfidence));
    expect(withRow[0].confidence).toBe(0.95);

    const withoutRow = await db
      .select()
      .from(judgments)
      .where(eq(judgments.id, withoutConfidence));
    expect(withoutRow[0].confidence).toBeNull();
  });

  it("writes and reads back llm_calibration_items.confidence as nullable", async () => {
    const { projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db.insert(queries).values({
      id: queryId,
      projectId,
      text: "q",
      hash: "h",
    });
    const goldenTaskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId,
      queryId,
      productId: "p1",
      grade: 3,
      rationale: "r",
    });
    const configId = crypto.randomUUID();
    await db.insert(llmConfigs).values({
      id: configId,
      projectId,
      name: "cfg",
      provider: "workers_ai",
      model: "m",
      promptTemplate: "tpl",
    });
    const runId = crypto.randomUUID();
    await db.insert(llmCalibrationRuns).values({
      id: runId,
      projectId,
      llmConfigId: configId,
      promptVersion: 1,
      model: "m",
    });

    const itemId = crypto.randomUUID();
    await db.insert(llmCalibrationItems).values({
      id: itemId,
      runId,
      goldenTaskId,
      expectedGrade: 3,
      llmGrade: 3,
      confidence: 0.88,
    });

    const row = await db
      .select()
      .from(llmCalibrationItems)
      .where(eq(llmCalibrationItems.id, itemId));
    expect(row[0].confidence).toBe(0.88);
  });

  it("writes and reads back llm_calibration_runs kappa/ece/confidence_gate as nullable", async () => {
    const { projectId } = await seedScope();
    const configId = crypto.randomUUID();
    await db.insert(llmConfigs).values({
      id: configId,
      projectId,
      name: "cfg",
      provider: "workers_ai",
      model: "m",
      promptTemplate: "tpl",
    });

    const runId = crypto.randomUUID();
    await db.insert(llmCalibrationRuns).values({
      id: runId,
      projectId,
      llmConfigId: configId,
      promptVersion: 1,
      model: "m",
      kappa: 0.75,
      ece: 0.12,
      confidenceGate: 1,
    });

    const row = await db
      .select()
      .from(llmCalibrationRuns)
      .where(eq(llmCalibrationRuns.id, runId));
    expect(row[0]).toMatchObject({
      kappa: 0.75,
      ece: 0.12,
      confidenceGate: 1,
    });

    const nullRunId = crypto.randomUUID();
    await db.insert(llmCalibrationRuns).values({
      id: nullRunId,
      projectId,
      llmConfigId: configId,
      promptVersion: 1,
      model: "m",
    });
    const nullRow = await db
      .select()
      .from(llmCalibrationRuns)
      .where(eq(llmCalibrationRuns.id, nullRunId));
    expect(nullRow[0]).toMatchObject({
      kappa: null,
      ece: null,
      confidenceGate: null,
    });
  });
});
