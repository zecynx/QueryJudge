/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  goldLabels,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
} from "../src/db/schema";
import type { Env } from "../src/env";
import { finalizePair } from "../src/judging/finalize";
import { reasonRequired, validateGrade } from "../src/judging/grading";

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

let db: DrizzleDb;
let projectId = "";
let queryId = "";
const productId = "prod-1";

/**
 * Creates a fresh round + snapshot + pair for the shared (query, product)
 * key, simulating "the next round re-lists the same product for the same
 * query". Returns the new pair id.
 */
async function makePair(tag: string): Promise<string> {
  const roundId = crypto.randomUUID();
  await db
    .insert(evalRounds)
    .values({ id: roundId, projectId, name: `round-${tag}` });
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: "Coffee Maker 2000",
    fingerprint: `fp-${tag}`,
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
  });
  return pairId;
}

async function activeLabels() {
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

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  const tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Finalize Tenant" });
  projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "Finalize Project" });
  queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "coffee maker",
    hash: "hash-coffee-maker",
  });
});

describe("validateGrade", () => {
  it("accepts integer grades in [0, levels)", () => {
    expect(validateGrade(0, 4)).toBe(0);
    expect(validateGrade(3, 4)).toBe(3);
  });

  it("rejects out-of-range grades", () => {
    expect(validateGrade(-1, 4)).toBeNull();
    expect(validateGrade(4, 4)).toBeNull();
  });

  it("rejects non-integer and non-number input", () => {
    expect(validateGrade("2", 4)).toBeNull();
    expect(validateGrade(null, 4)).toBeNull();
    expect(validateGrade(1.5, 4)).toBeNull();
    expect(validateGrade(NaN, 4)).toBeNull();
  });
});

describe("reasonRequired", () => {
  it("requires a reason for grades below 2", () => {
    expect(reasonRequired(0)).toBe(true);
    expect(reasonRequired(1)).toBe(true);
    expect(reasonRequired(2)).toBe(false);
  });
});

describe("finalizePair", () => {
  it("creates an active version-1 gold label and finalizes the pair", async () => {
    const pairId = await makePair("first");

    const result = await finalizePair(db, pairId, 3, "human");

    expect(typeof result.goldLabelId).toBe("string");

    const labels = await activeLabels();
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({
      id: result.goldLabelId,
      projectId,
      queryId,
      productId,
      grade: 3,
      version: 1,
      source: "human",
      active: 1,
      supersededBy: null,
    });

    const pairRows = await db.select().from(pairs).where(eq(pairs.id, pairId));
    expect(pairRows[0].status).toBe("finalized");
  });

  it("supersedes the previous active label and bumps the version on re-finalization", async () => {
    const secondPairId = await makePair("second");

    const first = await activeLabels();
    expect(first).toHaveLength(1);
    const firstLabelId = first[0].id;

    const result = await finalizePair(db, secondPairId, 1, "arbitration");

    // Old row: inactive, points at the new label.
    const oldRows = await db
      .select()
      .from(goldLabels)
      .where(eq(goldLabels.id, firstLabelId));
    expect(oldRows[0]).toMatchObject({
      active: 0,
      supersededBy: result.goldLabelId,
      version: 1,
    });
    expect(oldRows[0].updatedAt).toBeInstanceOf(Date);

    // New row: the only active one for the key, version 2.
    const active = await activeLabels();
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      id: result.goldLabelId,
      version: 2,
      grade: 1,
      source: "arbitration",
      active: 1,
      supersededBy: null,
    });

    const pairRows = await db
      .select()
      .from(pairs)
      .where(eq(pairs.id, secondPairId));
    expect(pairRows[0].status).toBe("finalized");
  });

  it("records the pair snapshot's fingerprint on the gold label", async () => {
    const pairId = await makePair("fp");

    const result = await finalizePair(db, pairId, 2, "human");

    const labels = await activeLabels();
    expect(labels).toHaveLength(1);
    expect(labels[0].id).toBe(result.goldLabelId);
    expect(labels[0].fingerprint).toBe("fp-fp");
  });

  it("records the new snapshot's fingerprint when superseding", async () => {
    const firstPairId = await makePair("fp-old");
    await finalizePair(db, firstPairId, 3, "human");
    const before = await activeLabels();
    const secondPairId = await makePair("fp-new");

    await finalizePair(db, secondPairId, 1, "arbitration");

    const active = await activeLabels();
    expect(active).toHaveLength(1);
    expect(active[0].version).toBe(before[0].version + 1);
    expect(active[0].fingerprint).toBe("fp-fp-new");
  });

  it("reads and writes the invalidation staging columns on pairs", async () => {
    const pairId = await makePair("staging");

    const before = await db.select().from(pairs).where(eq(pairs.id, pairId));
    expect(before[0].prevGrade).toBeNull();
    expect(before[0].prevFingerprint).toBeNull();

    await db
      .update(pairs)
      .set({ prevGrade: 2, prevFingerprint: "fp-previous" })
      .where(eq(pairs.id, pairId));

    const after = await db.select().from(pairs).where(eq(pairs.id, pairId));
    expect(after[0].prevGrade).toBe(2);
    expect(after[0].prevFingerprint).toBe("fp-previous");
    expect(after[0].status).toBe("pending");
  });

  it("rejects an unknown pair id", async () => {
    await expect(
      finalizePair(db, crypto.randomUUID(), 2, "human"),
    ).rejects.toThrow("pair not found");
  });
});
