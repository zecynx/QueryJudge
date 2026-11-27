/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  arbitrations,
  assignments,
  evalRounds,
  fetchJobs,
  goldenResults,
  goldenTasks,
  goldLabels,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  raterQualifications,
  resampleRecords,
  searchSources,
  tenants,
  users,
} from "../src/db/schema";
import { syncRoundStatus } from "../src/judging/round-status";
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
  await db.insert(tenants).values({ id: tenantId, name: "Judge Tenant" });
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email: `${userId}@example.com`,
    name: "Judge",
    passwordHash: "hash",
  });
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "JP" });
  return { tenantId, userId, projectId };
}

describe("judging schema", () => {
  it("inserts and reads back a row in every judging table", async () => {
    const { userId, projectId } = await seedScope();

    const queryId = crypto.randomUUID();
    await db.insert(queries).values({
      id: queryId,
      projectId,
      text: "蓝牙耳机",
      category: "electronics",
      queryType: "search",
      frequency: 42,
      hash: "h1",
    });
    const queryRow = await db
      .select()
      .from(queries)
      .where(eq(queries.id, queryId));
    expect(queryRow).toHaveLength(1);
    expect(queryRow[0]).toMatchObject({
      id: queryId,
      projectId,
      text: "蓝牙耳机",
      category: "electronics",
      queryType: "search",
      frequency: 42,
      hash: "h1",
    });
    expect(queryRow[0].createdAt).toBeInstanceOf(Date);

    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({ id: roundId, projectId, name: "R1" });
    const roundRow = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId));
    expect(roundRow[0]).toMatchObject({
      id: roundId,
      name: "R1",
      status: "draft",
      config: "{}",
    });

    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: "p1",
      title: "T",
      category: "C",
      imageUrl: "U",
      price: "9.9",
      attrs: '{"color":"black"}',
      fingerprint: "fp",
      roundId,
    });
    const snapshotRow = await db
      .select()
      .from(productSnapshots)
      .where(eq(productSnapshots.id, snapshotId));
    expect(snapshotRow[0]).toMatchObject({
      id: snapshotId,
      projectId,
      productId: "p1",
      fingerprint: "fp",
      roundId,
      attrs: '{"color":"black"}',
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
    const pairRow = await db.select().from(pairs).where(eq(pairs.id, pairId));
    expect(pairRow[0]).toMatchObject({
      id: pairId,
      status: "pending",
      reuseFlag: 0,
      rank: 1,
    });

    const assignmentId = crypto.randomUUID();
    await db.insert(assignments).values({
      id: assignmentId,
      pairId,
      userId,
      seq: 1,
    });
    const assignmentRow = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, assignmentId));
    expect(assignmentRow[0]).toMatchObject({
      id: assignmentId,
      kind: "initial",
      status: "assigned",
      submittedAt: null,
    });
    expect(assignmentRow[0].assignedAt).toBeInstanceOf(Date);

    const judgmentId = crypto.randomUUID();
    await db.insert(judgments).values({
      id: judgmentId,
      pairId,
      assignmentId,
      source: "human",
      grade: 2,
      reason: "ok",
      judgeId: userId,
    });
    const judgmentRow = await db
      .select()
      .from(judgments)
      .where(eq(judgments.id, judgmentId));
    expect(judgmentRow[0]).toMatchObject({
      id: judgmentId,
      pairId,
      assignmentId,
      source: "human",
      grade: 2,
      judgeId: userId,
    });

    const arbitrationId = crypto.randomUUID();
    await db.insert(arbitrations).values({
      id: arbitrationId,
      pairId,
      arbitratorId: userId,
      grade: 3,
      reason: "override",
      overruledAssignmentIds: `[${JSON.stringify(assignmentId)}]`,
    });
    const arbitrationRow = await db
      .select()
      .from(arbitrations)
      .where(eq(arbitrations.id, arbitrationId));
    expect(arbitrationRow[0]).toMatchObject({
      id: arbitrationId,
      pairId,
      grade: 3,
      overruledAssignmentIds: `[${JSON.stringify(assignmentId)}]`,
    });

    const goldLabelId = crypto.randomUUID();
    await db.insert(goldLabels).values({
      id: goldLabelId,
      projectId,
      queryId,
      productId: "p1",
      grade: 4,
      source: "arbitration",
    });
    const goldRow = await db
      .select()
      .from(goldLabels)
      .where(eq(goldLabels.id, goldLabelId));
    expect(goldRow[0]).toMatchObject({
      id: goldLabelId,
      grade: 4,
      version: 1,
      source: "arbitration",
      active: 1,
      supersededBy: null,
    });
    expect(goldRow[0].updatedAt).toBeInstanceOf(Date);
  });

  it("enforces unique (project_id, hash) on queries", async () => {
    const { projectId } = await seedScope();
    const insert = () =>
      db.insert(queries).values({
        id: crypto.randomUUID(),
        projectId,
        text: "q",
        hash: "dup-hash",
      });
    await insert();
    await expect(insert()).rejects.toThrow();
  });

  it("enforces unique (round_id, query_id, product_id) on pairs", async () => {
    const { projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({ id: roundId, projectId, name: "R" });
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: "p",
      title: "T",
      fingerprint: "fp",
      roundId,
    });
    const insert = () =>
      db.insert(pairs).values({
        id: crypto.randomUUID(),
        roundId,
        queryId,
        productId: "p",
        snapshotId,
        rank: 1,
      });
    await insert();
    await expect(insert()).rejects.toThrow();
  });

  it("enforces unique (pair_id, user_id) on assignments", async () => {
    const { userId, projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({ id: roundId, projectId, name: "R" });
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: "p",
      title: "T",
      fingerprint: "fp",
      roundId,
    });
    const pairId = crypto.randomUUID();
    await db.insert(pairs).values({
      id: pairId,
      roundId,
      queryId,
      productId: "p",
      snapshotId,
      rank: 1,
    });
    const insert = () =>
      db.insert(assignments).values({
        id: crypto.randomUUID(),
        pairId,
        userId,
        seq: 1,
      });
    await insert();
    await expect(insert()).rejects.toThrow();
  });

  it("enforces partial unique index on gold_labels (active = 1 only)", async () => {
    const { projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });

    const insertGold = (active: number) =>
      db.insert(goldLabels).values({
        id: crypto.randomUUID(),
        projectId,
        queryId,
        productId: "p1",
        grade: 4,
        source: "arbitration",
        active,
      });

    // two active rows with the same key must fail
    await insertGold(1);
    await expect(insertGold(1)).rejects.toThrow();

    // one active + one inactive with the same key is allowed
    await expect(insertGold(0)).resolves.toBeDefined();

    // multiple inactive rows with the same key are allowed
    await expect(insertGold(0)).resolves.toBeDefined();
  });

  it("rejects product_snapshot without a title", async () => {
    const { projectId } = await seedScope();
    const snapshotId = crypto.randomUUID();
    await expect(
      // @ts-expect-error 故意缺 title 以触发 D1 NOT NULL 约束
      db.insert(productSnapshots).values({
        id: snapshotId,
        projectId,
        productId: "p-no-title",
        fingerprint: "fp",
      }),
    ).rejects.toThrow();
  });

  it("inserts and reads back M4 QC rows", async () => {
    const { userId, projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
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

    const goldenTaskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId,
      queryId,
      productId: "p1",
      grade: 4,
      rationale: "exact match",
    });
    const goldenTaskRow = await db
      .select()
      .from(goldenTasks)
      .where(eq(goldenTasks.id, goldenTaskId));
    expect(goldenTaskRow[0]).toMatchObject({
      id: goldenTaskId,
      projectId,
      queryId,
      productId: "p1",
      grade: 4,
      rationale: "exact match",
      useCount: 0,
      active: 1,
    });
    expect(goldenTaskRow[0].createdAt).toBeInstanceOf(Date);

    // Golden assignment: pair_id is null, golden_task_id is set.
    const assignmentId = crypto.randomUUID();
    await db.insert(assignments).values({
      id: assignmentId,
      pairId: null,
      userId,
      goldenTaskId,
      kind: "golden",
      seq: 1,
    });
    const goldenAssignmentRow = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, assignmentId));
    expect(goldenAssignmentRow[0]).toMatchObject({
      id: assignmentId,
      pairId: null,
      goldenTaskId,
      kind: "golden",
      status: "assigned",
      submittedAt: null,
    });

    const goldenResultId = crypto.randomUUID();
    await db.insert(goldenResults).values({
      id: goldenResultId,
      goldenTaskId,
      userId,
      assignmentId,
      grade: 3,
      correct: 0,
      context: "exam",
    });
    const goldenResultRow = await db
      .select()
      .from(goldenResults)
      .where(eq(goldenResults.id, goldenResultId));
    expect(goldenResultRow[0]).toMatchObject({
      id: goldenResultId,
      goldenTaskId,
      userId,
      assignmentId,
      grade: 3,
      correct: 0,
      context: "exam",
    });
    expect(goldenResultRow[0].createdAt).toBeInstanceOf(Date);

    const qualificationId = crypto.randomUUID();
    await db.insert(raterQualifications).values({
      id: qualificationId,
      projectId,
      userId,
      examScore: 0.8,
    });
    const qualificationRow = await db
      .select()
      .from(raterQualifications)
      .where(eq(raterQualifications.id, qualificationId));
    expect(qualificationRow[0]).toMatchObject({
      id: qualificationId,
      projectId,
      userId,
      status: "qualified",
      examScore: 0.8,
      suspendedAt: null,
      suspendReason: null,
    });
    expect(qualificationRow[0].qualifiedAt).toBeInstanceOf(Date);

    const resampleRecordId = crypto.randomUUID();
    await db.insert(resampleRecords).values({
      id: resampleRecordId,
      roundId,
      pairId,
      originalGrade: 2,
      regrade: 3,
      overturned: 1,
    });
    const resampleRecordRow = await db
      .select()
      .from(resampleRecords)
      .where(eq(resampleRecords.id, resampleRecordId));
    expect(resampleRecordRow[0]).toMatchObject({
      id: resampleRecordId,
      roundId,
      pairId,
      originalGrade: 2,
      regrade: 3,
      overturned: 1,
    });
    expect(resampleRecordRow[0].createdAt).toBeInstanceOf(Date);
  });

  it("allows repeated golden/exam assignments for the same user and golden task", async () => {
    const { userId, projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
    const goldenTaskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId,
      queryId,
      productId: "p1",
      grade: 4,
      rationale: "exact match",
    });
    // pair_id IS NULL rows are outside the partial unique index, so the
    // same user may retake an exam / be re-issued golden tasks freely.
    const insert = (kind: "exam" | "golden") =>
      db.insert(assignments).values({
        id: crypto.randomUUID(),
        pairId: null,
        userId,
        goldenTaskId,
        kind,
        seq: 1,
      });
    await insert("exam");
    await expect(insert("exam")).resolves.toBeDefined();
    await expect(insert("golden")).resolves.toBeDefined();
  });

  it("enforces unique (project_id, user_id) on rater_qualifications", async () => {
    const { userId, projectId } = await seedScope();
    const insert = () =>
      db.insert(raterQualifications).values({
        id: crypto.randomUUID(),
        projectId,
        userId,
      });
    await insert();
    await expect(insert()).rejects.toThrow();
  });

  it("accepts 'resample' as a judgments source", async () => {
    const { userId, projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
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
    const judgmentId = crypto.randomUUID();
    await db.insert(judgments).values({
      id: judgmentId,
      pairId,
      source: "resample",
      grade: 2,
      judgeId: userId,
    });
    const row = await db
      .select()
      .from(judgments)
      .where(eq(judgments.id, judgmentId));
    expect(row[0]).toMatchObject({ source: "resample", grade: 2 });
  });

  it("round-trips a pair-bound assignment with every column after the rebuild", async () => {
    const { userId, projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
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
    const assignmentId = crypto.randomUUID();
    const submittedAt = new Date(1_700_000_000_000);
    await db.insert(assignments).values({
      id: assignmentId,
      pairId,
      userId,
      kind: "initial",
      seq: 2,
      status: "submitted",
      submittedAt,
    });
    const row = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, assignmentId));
    expect(row[0]).toMatchObject({
      id: assignmentId,
      pairId,
      userId,
      goldenTaskId: null,
      kind: "initial",
      seq: 2,
      status: "submitted",
      submittedAt,
    });
    expect(row[0].assignedAt).toBeInstanceOf(Date);
  });

  it("inserts and reads back a search_sources row", async () => {
    const { projectId } = await seedScope();
    const sourceId = crypto.randomUUID();
    await db.insert(searchSources).values({
      id: sourceId,
      projectId,
      name: "ES prod",
      type: "elasticsearch",
      endpoint: "https://es.example.com:9200/products/_search",
      authConfig: "enc:v1:ciphertext",
      requestTpl: '{"query":{"match":{"title":"{{q}}"}}}',
      responseMap: '{"items":"hits.hits","id":"_id","title":"_source.title"}',
    });
    const row = await db
      .select()
      .from(searchSources)
      .where(eq(searchSources.id, sourceId));
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      id: sourceId,
      projectId,
      name: "ES prod",
      type: "elasticsearch",
      endpoint: "https://es.example.com:9200/products/_search",
      authConfig: "enc:v1:ciphertext",
      requestTpl: '{"query":{"match":{"title":"{{q}}"}}}',
      responseMap: '{"items":"hits.hits","id":"_id","title":"_source.title"}',
    });
    expect(row[0].createdAt).toBeInstanceOf(Date);
    expect(row[0].updatedAt).toBeInstanceOf(Date);
  });

  it("eval_rounds.search_source_id is nullable and accepts a valid FK", async () => {
    const { projectId } = await seedScope();
    const plainRoundId = crypto.randomUUID();
    await db
      .insert(evalRounds)
      .values({ id: plainRoundId, projectId, name: "plain" });
    const plainRow = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, plainRoundId));
    expect(plainRow[0].searchSourceId).toBeNull();

    const sourceId = crypto.randomUUID();
    await db.insert(searchSources).values({
      id: sourceId,
      projectId,
      name: "generic",
      type: "generic",
      endpoint: "https://api.example.com/search",
      authConfig: "enc:v1:ciphertext",
      requestTpl: "{}",
      responseMap: "{}",
    });
    const sourcedRoundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: sourcedRoundId,
      projectId,
      name: "sourced",
      searchSourceId: sourceId,
    });
    const sourcedRow = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, sourcedRoundId));
    expect(sourcedRow[0].searchSourceId).toBe(sourceId);
  });

  it("inserts and reads back a fetch_jobs row with defaults", async () => {
    const { projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "R",
      status: "collecting",
    });
    const jobId = crypto.randomUUID();
    await db.insert(fetchJobs).values({ id: jobId, roundId, queryId });
    const row = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.id, jobId));
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      id: jobId,
      roundId,
      queryId,
      status: "pending",
      attempts: 0,
      error: null,
    });
    expect(row[0].createdAt).toBeInstanceOf(Date);
    expect(row[0].updatedAt).toBeInstanceOf(Date);

    // Terminal states round-trip too (consumer writes these in Task 5).
    await db
      .update(fetchJobs)
      .set({ status: "failed", attempts: 3, error: "boom" })
      .where(eq(fetchJobs.id, jobId));
    const failed = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.id, jobId));
    expect(failed[0]).toMatchObject({
      status: "failed",
      attempts: 3,
      error: "boom",
    });
  });

  it("enforces unique (round_id, query_id) on fetch_jobs", async () => {
    const { projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({ id: roundId, projectId, name: "R" });
    const insert = () =>
      db.insert(fetchJobs).values({
        id: crypto.randomUUID(),
        roundId,
        queryId,
      });
    await insert();
    await expect(insert()).rejects.toThrow();
  });

  it("accepts 'collecting' as a round status and syncRoundStatus leaves it untouched", async () => {
    const { projectId } = await seedScope();
    const queryId = crypto.randomUUID();
    await db
      .insert(queries)
      .values({ id: queryId, projectId, text: "q", hash: "h" });
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "R",
      status: "collecting",
    });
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
      status: "finalized",
    });
    // Even with every pair finalized, a collecting round must not be
    // auto-advanced: the M6 consumer drives collecting→draft explicitly.
    await syncRoundStatus(db, roundId);
    const row = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId));
    expect(row[0].status).toBe("collecting");
  });
});
