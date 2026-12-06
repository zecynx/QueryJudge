import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildInsertInvalidatedJudgment,
  buildInsertReuseJudgment,
  claimAssignmentSlot,
  claimAssignmentSubmission,
  disableMemberWithAdminGuard,
  insertApiTokenWithinLimit,
  insertLlmVoteIfEligible,
} from "@queryjudge/core/db/dialect";
import * as schema from "@queryjudge/core/db/schema";
import {
  createPgSessionStore,
  ensurePgSessionSchema,
  isRetryablePgError,
  migratePgDatabase,
  openPgDatabase,
  type PgDatabase,
} from "../../src/db/postgres";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const MIGRATIONS = join(ROOT, "packages/core/drizzle-pg");

const PG_URL = process.env.PG_TEST_URL;
if (!PG_URL) {
  throw new Error("PG_TEST_URL is required for the PG adapter suite");
}

const schemaName = `adapter_${randomUUID().replaceAll("-", "")}`;

let admin: Client | undefined;
let opened: PgDatabase | undefined;
let db: PgDatabase["db"];

beforeAll(async () => {
  admin = new Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${quoteIdent(schemaName)}`);

  // The adapter owns its pool, so point every pooled connection at the test
  // schema through the connection string's `options` parameter.
  opened = openPgDatabase(searchPathUrl(PG_URL, schemaName), { poolSize: 25 });
  db = opened.db;
  await migratePgDatabase(opened.pool, MIGRATIONS, {
    migrationsSchema: schemaName,
  });
  await ensurePgSessionSchema(opened.pool);

  // Warm every pooled connection so the concurrency cases below start with
  // real parallelism instead of racing TCP handshakes.
  const clients = await Promise.all(
    Array.from({ length: 25 }, () => opened!.pool.connect()),
  );
  for (const client of clients) client.release();
});

afterAll(async () => {
  try {
    if (opened) await opened.pool.end();
  } finally {
    try {
      if (admin) {
        await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schemaName)} CASCADE`);
        await admin.end();
      }
    } finally {
      admin = undefined;
      opened = undefined;
    }
  }
});

function quoteIdent(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function searchPathUrl(url: string, schema: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c search_path=${schema}`);
  return parsed.toString();
}

function id(): string {
  return randomUUID();
}

interface PairFixture {
  tenantId: string;
  projectId: string;
  queryId: string;
  roundId: string;
  pairId: string;
  userIds: string[];
}

/** Minimal project/query/round/snapshot/pair graph, one user per human vote. */
async function seedPair(options: {
  humanVotesRequired?: number;
  userCount?: number;
} = {}): Promise<PairFixture> {
  const tenantId = id();
  const projectId = id();
  const queryId = id();
  const roundId = id();
  const snapshotId = id();
  const pairId = id();
  const userIds = Array.from({ length: options.userCount ?? 1 }, () => id());

  await db.unitOfWork((tx) => [
    tx.insert(schema.tenants).values({ id: tenantId, name: "Tenant" }),
    ...userIds.map((userId, index) =>
      tx.insert(schema.users).values({
        id: userId,
        tenantId,
        email: `user-${index}-${userId}@example.com`,
        name: `User ${index}`,
        passwordHash: "x",
      }),
    ),
    tx.insert(schema.projects).values({ id: projectId, tenantId, name: "Project" }),
    tx.insert(schema.queries).values({
      id: queryId,
      projectId,
      text: "coffee maker",
      hash: id(),
    }),
    tx.insert(schema.evalRounds).values({ id: roundId, projectId, name: "Round" }),
    tx.insert(schema.productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: "p1",
      title: "Product 1",
      fingerprint: id(),
    }),
    tx.insert(schema.pairs).values({
      id: pairId,
      roundId,
      queryId,
      productId: "p1",
      snapshotId,
      rank: 1,
      humanVotesRequired: options.humanVotesRequired ?? 2,
    }),
  ]);

  return { tenantId, projectId, queryId, roundId, pairId, userIds };
}

/** Pair plus one LLM config and one pending job generation. */
async function seedLlmVoteFixture(): Promise<PairFixture & {
  llmConfigId: string;
  jobId: string;
}> {
  const fixture = await seedPair({ humanVotesRequired: 0 });
  const llmConfigId = id();
  const jobId = id();

  await db.unitOfWork((tx) => [
    tx.insert(schema.llmConfigs).values({
      id: llmConfigId,
      projectId: fixture.projectId,
      name: "Judge",
      provider: "openai_compatible",
      model: "test-model",
      promptTemplate: "grade it",
    }),
    tx.insert(schema.llmJobs).values({
      id: jobId,
      roundId: fixture.roundId,
      pairId: fixture.pairId,
      llmConfigId,
      promptVersion: 1,
      model: "test-model",
      promptTemplate: "grade it",
    }),
  ]);

  return { ...fixture, llmConfigId, jobId };
}

function pgError(code: string): Error {
  const error = new Error("query failed");
  (error as { code?: string }).code = code;
  return error;
}

describe("postgres database port", () => {
  it("commits a unit of work and reports per-statement changes", async () => {
    const tenantId = id();
    const userId = id();

    const [a, b] = await db.unitOfWork((tx) => [
      tx.insert(schema.tenants).values({ id: tenantId, name: "Tenant" }),
      tx.insert(schema.users).values({
        id: userId,
        tenantId,
        email: `${userId}@example.com`,
        name: "A",
        passwordHash: "x",
      }),
    ]);

    expect(a!.changes).toBe(1);
    expect(b!.changes).toBe(1);
    expect(
      await db.allSql<{ id: string }>(
        sql`SELECT id FROM users WHERE id = ${userId}`,
      ),
    ).toEqual([{ id: userId }]);
  });

  it("rolls the whole unit of work back", async () => {
    const tenantId = id();

    await expect(
      db.unitOfWork((tx) => [
        tx.insert(schema.tenants).values({ id: tenantId, name: "Two" }),
        tx.insert(schema.tenants).values({ id: tenantId, name: "Duplicate" }),
      ]),
    ).rejects.toBeTruthy();

    expect(
      await db.allSql<{ id: string }>(
        sql`SELECT id FROM tenants WHERE id = ${tenantId}`,
      ),
    ).toEqual([]);
  });

  it("maps a null row count to zero changes", async () => {
    // SET reports no affected-row count (node-postgres rowCount === null).
    const result = await db.runSql(sql`SET LOCAL statement_timeout = '10s'`);
    expect(result.changes).toBe(0);
  });

  it("reports zero changes for a runSql statement that matches nothing", async () => {
    const result = await db.runSql(
      sql`UPDATE tenants SET name = 'x' WHERE id = ${id()}`,
    );
    expect(result.changes).toBe(0);
  });

  it("classifies serialization failures and deadlocks as retryable", () => {
    expect(isRetryablePgError(pgError("40001"))).toBe(true);
    expect(isRetryablePgError(pgError("40P01"))).toBe(true);
    expect(
      isRetryablePgError(new Error("wrapped", { cause: pgError("40001") })),
    ).toBe(true);
    expect(
      isRetryablePgError(
        new Error("double wrapped", {
          cause: new Error("inner", { cause: pgError("40P01") }),
        }),
      ),
    ).toBe(true);
    expect(isRetryablePgError(pgError("23505"))).toBe(false);
    expect(isRetryablePgError(new Error("plain"))).toBe(false);
    expect(isRetryablePgError("40001")).toBe(false);
  });

  it("caps concurrent assignment claims at human_votes_required and keeps seq unique", async () => {
    const fixture = await seedPair({ humanVotesRequired: 2, userCount: 5 });
    const at = new Date();

    const results = await Promise.all(
      fixture.userIds.map((userId) =>
        claimAssignmentSlot(db, id(), fixture.pairId, userId, at),
      ),
    );

    expect(results.filter((changes) => changes > 0)).toHaveLength(2);
    const rows = await db.allSql<{ seq: number }>(
      sql`SELECT seq FROM assignments WHERE pair_id = ${fixture.pairId} ORDER BY seq`,
    );
    expect(rows.map((row) => row.seq)).toEqual([1, 2]);
  });

  it("claims a submission once and rejects a duplicate", async () => {
    const fixture = await seedPair({ humanVotesRequired: 1, userCount: 1 });
    const [userId] = fixture.userIds;
    const assignmentId = id();

    expect(
      await claimAssignmentSlot(db, assignmentId, fixture.pairId, userId!, new Date()),
    ).toBe(1);
    expect(
      await claimAssignmentSubmission(db, assignmentId, userId!, new Date()),
    ).toBe(true);
    expect(
      await claimAssignmentSubmission(db, assignmentId, userId!, new Date()),
    ).toBe(false);
  });

  it("keeps a single tenant admin", async () => {
    const tenantId = id();
    const adminA = id();
    const adminB = id();

    await db.unitOfWork((tx) => [
      tx.insert(schema.tenants).values({ id: tenantId, name: "Tenant" }),
      tx.insert(schema.users).values([
        {
          id: adminA,
          tenantId,
          email: `${adminA}@example.com`,
          name: "Admin A",
          passwordHash: "x",
        },
        {
          id: adminB,
          tenantId,
          email: `${adminB}@example.com`,
          name: "Admin B",
          passwordHash: "x",
        },
      ]),
      tx.insert(schema.memberships).values([
        { id: id(), userId: adminA, tenantId, role: "tenant_admin" },
        { id: id(), userId: adminB, tenantId, role: "tenant_admin" },
      ]),
    ]);

    const [changesA, changesB] = await Promise.all([
      disableMemberWithAdminGuard(db, { id: adminA, tenantId }),
      disableMemberWithAdminGuard(db, { id: adminB, tenantId }),
    ]);

    expect(changesA + changesB).toBe(1);
    const active = await db.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM memberships
      INNER JOIN users ON users.id = memberships.user_id
      WHERE memberships.tenant_id = ${tenantId}
        AND memberships.role = 'tenant_admin'
        AND memberships.project_id IS NULL
        AND users.status = 'active'
    `);
    expect(active[0]!.count).toBe(1);
  });

  it("inserts an LLM vote once for duplicate deliveries", async () => {
    const fixture = await seedLlmVoteFixture();
    const args = {
      pairId: fixture.pairId,
      llmConfigId: fixture.llmConfigId,
      grade: 3,
      reason: "rel",
      confidence: null,
      jobId: fixture.jobId,
      roundId: fixture.roundId,
      attempts: 0,
      createdAt: new Date(),
    };

    const results = await Promise.allSettled([
      insertLlmVoteIfEligible(db, { ...args, id: id() }),
      insertLlmVoteIfEligible(db, { ...args, id: id() }),
    ]);
    // Duplicate deliveries are idempotent: both calls settle (the loser writes
    // zero rows) and only one judgment survives.
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);

    await insertLlmVoteIfEligible(db, { ...args, id: id() });

    const rows = await db.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM judgments
      WHERE pair_id = ${fixture.pairId} AND source = 'llm'
    `);
    expect(rows[0]!.count).toBe(1);
  });

  it("writes one reuse judgment and keeps the guarded update paired", async () => {
    const fixture = await seedPair();
    const at = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    const judgmentId = id();

    const run = () =>
      db.unitOfWork((tx) => [
        buildInsertReuseJudgment(tx, {
          id: judgmentId,
          pairId: fixture.pairId,
          grade: 4,
          reason: "reuse",
          at,
        }),
        tx
          .update(schema.pairs)
          .set({ status: "finalized", reuseFlag: 1 })
          .where(
            and(
              eq(schema.pairs.id, fixture.pairId),
              eq(schema.pairs.status, "pending"),
              eq(schema.pairs.skipReuseDetection, 0),
            ),
          ),
      ]);

    const first = await run();
    const second = await run();

    expect(first.map((result) => result.changes)).toEqual([1, 1]);
    expect(second.map((result) => result.changes)).toEqual([0, 0]);

    const rows = await db.allSql<{
      grade: number;
      source: string;
      created_at: Date | string;
    }>(sql`
      SELECT grade, source, created_at FROM judgments
      WHERE pair_id = ${fixture.pairId}
    `);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ grade: 4, source: "reused" });
    expect(new Date(rows[0]!.created_at).getTime()).toBe(at.getTime());
  });

  it("writes one invalidated judgment with the staged grade", async () => {
    const fixture = await seedPair();
    const at = new Date(Date.UTC(2026, 0, 3, 4, 5, 6));
    const judgmentId = id();

    await db.unitOfWork((tx) => [
      tx
        .update(schema.pairs)
        .set({ status: "invalidated", prevGrade: 2 })
        .where(eq(schema.pairs.id, fixture.pairId)),
    ]);

    const run = () =>
      db.unitOfWork((tx) => [
        buildInsertInvalidatedJudgment(tx, {
          id: judgmentId,
          pairId: fixture.pairId,
          reason: "exempt",
          at,
        }),
        tx
          .update(schema.pairs)
          .set({ status: "finalized", reuseFlag: 1 })
          .where(
            and(
              eq(schema.pairs.id, fixture.pairId),
              eq(schema.pairs.status, "invalidated"),
              isNotNull(schema.pairs.prevGrade),
            ),
          ),
      ]);

    const first = await run();
    const second = await run();

    expect(first.map((result) => result.changes)).toEqual([1, 1]);
    expect(second.map((result) => result.changes)).toEqual([0, 0]);

    const rows = await db.allSql<{
      grade: number;
      created_at: Date | string;
    }>(sql`
      SELECT grade, created_at FROM judgments
      WHERE pair_id = ${fixture.pairId}
    `);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.grade).toBe(2);
    expect(new Date(rows[0]!.created_at).getTime()).toBe(at.getTime());
  });

  it("caps concurrent API token inserts at API_TOKEN_LIMIT", async () => {
    const tenantId = id();
    const userId = id();

    await db.unitOfWork((tx) => [
      tx.insert(schema.tenants).values({ id: tenantId, name: "Tenant" }),
      tx.insert(schema.users).values({
        id: userId,
        tenantId,
        email: `${userId}@example.com`,
        name: "Token Owner",
        passwordHash: "x",
      }),
    ]);

    const results = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        insertApiTokenWithinLimit(db, {
          id: id(),
          tenantId,
          userId,
          name: `token-${index}`,
          tokenHash: id(),
          prefix: "qj_test",
          createdAt: new Date(),
        }),
      ),
    );

    expect(results.filter((changes) => changes > 0)).toHaveLength(20);
    const rows = await db.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM api_tokens WHERE user_id = ${userId}
    `);
    expect(rows[0]!.count).toBe(20);
  });
});

describe("postgres session store", () => {
  it("round-trips values, overwrites, expires, and deletes", async () => {
    let now = 1_000_000;
    const store = createPgSessionStore(opened!.pool, { now: () => now });

    await store.put("sess:pg:a", "one", { expirationTtl: 60 });
    expect(await store.get("sess:pg:a")).toBe("one");

    await store.put("sess:pg:a", "two", { expirationTtl: 60 });
    expect(await store.get("sess:pg:a")).toBe("two");

    now += 61_000;
    expect(await store.get("sess:pg:a")).toBeNull();
    const remaining = await db.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM sessions WHERE token = 'sess:pg:a'
    `);
    expect(remaining[0]!.count).toBe(0);

    await store.put("sess:pg:b", "value", { expirationTtl: 60 });
    await store.delete("sess:pg:b");
    expect(await store.get("sess:pg:b")).toBeNull();
  });

  it("does not delete a session refreshed between the read and expiry cleanup", async () => {
    let now = 3_000_000;
    const store = createPgSessionStore(opened!.pool, { now: () => now });
    await store.put("sess:pg:race", "stale", { expirationTtl: 60 });

    // The row is now expired according to the store's clock.
    now += 61_000;

    // Interpose on the SELECT: refresh the row through the real pool before
    // get() issues its cleanup DELETE, simulating a concurrent put().
    const racyPool = {
      async query(text: string, params?: unknown[]) {
        const result = await opened!.pool.query(text, params);
        if (text.startsWith("SELECT data, expires_at")) {
          await opened!.pool.query(
            "UPDATE sessions SET expires_at = $2 WHERE token = $1",
            ["sess:pg:race", now + 60_000],
          );
        }
        return result;
      },
    };
    const racyStore = createPgSessionStore(racyPool as unknown as Pool, {
      now: () => now,
    });

    expect(await racyStore.get("sess:pg:race")).toBeNull();

    const remaining = await db.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM sessions WHERE token = 'sess:pg:race'
    `);
    expect(remaining[0]!.count).toBe(1);
  });

  it("defaults missing expirationTtl to seven days", async () => {
    let now = 2_000_000;
    const store = createPgSessionStore(opened!.pool, { now: () => now });

    await store.put("sess:pg:default", "value");
    now += 6 * 24 * 60 * 60 * 1000;
    expect(await store.get("sess:pg:default")).toBe("value");
    now += 2 * 24 * 60 * 60 * 1000;
    expect(await store.get("sess:pg:default")).toBeNull();
  });
});
