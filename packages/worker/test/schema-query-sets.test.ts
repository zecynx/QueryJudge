/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  evalRounds,
  projects,
  queries,
  querySetMembers,
  querySets,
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
  await db.insert(tenants).values({ id: tenantId, name: "QS Tenant" });
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email: `${userId}@example.com`,
    name: "Sampler",
    passwordHash: "hash",
  });
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "QSP" });
  return { tenantId, userId, projectId };
}

async function seedQuery(projectId: string, hash: string): Promise<string> {
  const queryId = crypto.randomUUID();
  await db
    .insert(queries)
    .values({ id: queryId, projectId, text: `query-${hash}`, hash });
  return queryId;
}

describe("query sets schema", () => {
  it("inserts a set with two members and reads everything back", async () => {
    const { userId, projectId } = await seedScope();
    const query1Id = await seedQuery(projectId, "h1");
    const query2Id = await seedQuery(projectId, "h2");

    const setId = crypto.randomUUID();
    await db.insert(querySets).values({
      id: setId,
      projectId,
      name: "Sample A",
      description: "first sampled set",
      method: "stratified",
      spec: '{"size":2,"strata":["category"]}',
      createdBy: userId,
    });
    const setRows = await db
      .select()
      .from(querySets)
      .where(eq(querySets.id, setId));
    expect(setRows).toHaveLength(1);
    expect(setRows[0]).toMatchObject({
      id: setId,
      projectId,
      name: "Sample A",
      description: "first sampled set",
      method: "stratified",
      spec: '{"size":2,"strata":["category"]}',
      parentSetId: null,
      createdBy: userId,
    });
    expect(setRows[0].createdAt).toBeInstanceOf(Date);

    await db.insert(querySetMembers).values([
      {
        querySetId: setId,
        queryId: query1Id,
        stratum: "electronics",
        inclusionProb: 0.5,
      },
      { querySetId: setId, queryId: query2Id, inclusionProb: 1 },
    ]);
    const members = await db
      .select()
      .from(querySetMembers)
      .where(eq(querySetMembers.querySetId, setId));
    expect(members).toHaveLength(2);
    const byQuery = new Map(members.map((m) => [m.queryId, m]));
    expect(byQuery.get(query1Id)).toMatchObject({
      querySetId: setId,
      queryId: query1Id,
      stratum: "electronics",
      inclusionProb: 0.5,
      source: "sampled",
      sourceRoundId: null,
      note: null,
    });
    expect(byQuery.get(query2Id)).toMatchObject({
      querySetId: setId,
      queryId: query2Id,
      stratum: null,
      inclusionProb: 1,
      source: "sampled",
      sourceRoundId: null,
      note: null,
    });
  });

  it("enforces the (query_set_id, query_id) primary key", async () => {
    const { userId, projectId } = await seedScope();
    const queryId = await seedQuery(projectId, "dup");
    const setId = crypto.randomUUID();
    await db.insert(querySets).values({
      id: setId,
      projectId,
      name: "Dup",
      method: "random",
      spec: "{}",
      createdBy: userId,
    });
    const insert = () =>
      db
        .insert(querySetMembers)
        .values({ querySetId: setId, queryId, inclusionProb: 1 });
    await insert();
    await expect(insert()).rejects.toThrow();
  });

  it("eval_rounds.query_set_id is nullable and accepts a valid set id", async () => {
    const { userId, projectId } = await seedScope();

    const plainRoundId = crypto.randomUUID();
    await db
      .insert(evalRounds)
      .values({ id: plainRoundId, projectId, name: "plain" });
    const plainRow = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, plainRoundId));
    expect(plainRow[0].querySetId).toBeNull();

    const setId = crypto.randomUUID();
    await db.insert(querySets).values({
      id: setId,
      projectId,
      name: "S",
      method: "pps",
      spec: "{}",
      createdBy: userId,
    });
    const setRoundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: setRoundId,
      projectId,
      name: "from-set",
      querySetId: setId,
    });
    const setRow = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, setRoundId));
    expect(setRow[0].querySetId).toBe(setId);
  });
});
