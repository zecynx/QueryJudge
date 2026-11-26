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
  goldLabels,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
  users,
} from "../src/db/schema";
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
});
