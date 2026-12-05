/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "../src/db/client";
import {
  evalRounds,
  goldLabels,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { finalizePair } from "@queryjudge/core/judging/finalize";
import { productFingerprint } from "@queryjudge/core/judging/fingerprint";
import { detectReuse, type ReuseReport } from "@queryjudge/core/judging/reuse";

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

let db: Database;
let projectId = "";
let queryId = "";
let round2Id = "";
let report: ReuseReport;

/** The project's default fingerprint fields (schema default). */
const FP_FIELDS = ["title", "category", "image_url", "price"];

interface ProductSpec {
  title: string;
  category: string;
  imageUrl: string;
  price: string;
  attrs: string | null;
}

/** R1 catalog: every product that enters round 2 with an active label. */
const R1_SPECS: Record<string, ProductSpec> = {
  "p-same": { title: "Same Product", category: "cat-a", imageUrl: "https://img/same", price: "9.99", attrs: null },
  "p-arb": { title: "Arbitrated Product", category: "cat-a", imageUrl: "https://img/arb", price: "19.99", attrs: null },
  "p-title": { title: "Old Title", category: "cat-a", imageUrl: "https://img/title", price: "5.00", attrs: null },
  "p-category": { title: "Category Product", category: "cat-old", imageUrl: "https://img/cat", price: "7.00", attrs: null },
  "p-price": { title: "Price Product", category: "cat-a", imageUrl: "https://img/price", price: "1.00", attrs: null },
  "p-attrs": { title: "Attrs Product", category: "cat-a", imageUrl: "https://img/attrs", price: "3.00", attrs: '{"color":"red"}' },
  "p-rating": { title: "Rating Product", category: "cat-a", imageUrl: "https://img/rating", price: "4.00", attrs: null },
};

/** R2 changes: configured fields change the fingerprint; attrs does not. */
const R2_OVERRIDES: Record<string, Partial<ProductSpec>> = {
  "p-title": { title: "New Title" },
  "p-category": { category: "cat-new" },
  "p-price": { price: "2.00" },
  "p-attrs": { attrs: '{"color":"blue"}' },
};

function specFor(round: 1 | 2, productId: string): ProductSpec {
  const base = R1_SPECS[productId];
  if (round === 1) return base;
  return { ...base, ...(R2_OVERRIDES[productId] ?? {}) };
}

function fingerprintOf(productId: string, spec: ProductSpec): Promise<string> {
  return productFingerprint(FP_FIELDS, {
    title: spec.title,
    category: spec.category,
    image_url: spec.imageUrl,
    price: spec.price,
    attrs: spec.attrs,
    product_id: productId,
  });
}

/** Creates a snapshot + pair for (queryId, productId) in the given round. */
async function makePair(
  roundId: string,
  productId: string,
  spec: ProductSpec,
  status: "pending" | "rating" = "pending",
): Promise<string> {
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: spec.title,
    category: spec.category,
    imageUrl: spec.imageUrl,
    price: spec.price,
    attrs: spec.attrs,
    fingerprint: await fingerprintOf(productId, spec),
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
    status,
  });
  return pairId;
}

async function makeRound(name: string): Promise<string> {
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({ id: roundId, projectId, name });
  return roundId;
}

async function pairOf(roundId: string, productId: string) {
  const rows = await db
    .select()
    .from(pairs)
    .where(and(eq(pairs.roundId, roundId), eq(pairs.productId, productId)));
  return rows[0];
}

async function judgmentsOf(pairId: string) {
  return db.select().from(judgments).where(eq(judgments.pairId, pairId));
}

async function labelsOf(productId: string) {
  return db
    .select()
    .from(goldLabels)
    .where(and(eq(goldLabels.projectId, projectId), eq(goldLabels.productId, productId)));
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  const tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Reuse Tenant" });
  projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "Reuse Project" });
  queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "shared query",
    hash: "hash-shared-query",
  });

  // --- Round 1: finalize one pair per product (mixed human/arbitration). ---
  const round1Id = await makeRound("round-1");
  const r1Finalizations: Record<string, { grade: number; source: "human" | "arbitration" }> = {
    "p-same": { grade: 3, source: "human" },
    "p-arb": { grade: 1, source: "arbitration" },
    "p-title": { grade: 2, source: "human" },
    "p-category": { grade: 2, source: "human" },
    "p-price": { grade: 2, source: "human" },
    "p-attrs": { grade: 2, source: "human" },
    "p-rating": { grade: 3, source: "human" },
  };
  for (const [productId, fin] of Object.entries(r1Finalizations)) {
    const pairId = await makePair(round1Id, productId, specFor(1, productId));
    await finalizePair(db, pairId, fin.grade, fin.source);
  }

  // Re-finalize p-same in a later round so its active label is version 2 —
  // the reuse reason must cite the CURRENT active version.
  const round1bId = await makeRound("round-1b");
  const pSameAgain = await makePair(round1bId, "p-same", specFor(1, "p-same"));
  await finalizePair(db, pSameAgain, 3, "human");

  // Pre-M3 label: active gold label with NULL fingerprint (direct insert,
  // simulating M2-era data that predates the fingerprint column).
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId,
    queryId,
    productId: "p-nullfp",
    grade: 2,
    fingerprint: null,
    version: 1,
    source: "human",
    active: 1,
    updatedAt: new Date(),
  });

  // --- Round 2: same query, mixed product changes. ---
  round2Id = await makeRound("round-2");
  for (const productId of Object.keys(R1_SPECS)) {
    if (productId === "p-rating") continue; // created below with status 'rating'
    await makePair(round2Id, productId, specFor(2, productId));
  }
  await makePair(round2Id, "p-nullfp", {
    title: "Null Fp Product",
    category: "cat-a",
    imageUrl: "https://img/nullfp",
    price: "6.00",
    attrs: null,
  });
  await makePair(round2Id, "p-new", {
    title: "Brand New Product",
    category: "cat-b",
    imageUrl: "https://img/new",
    price: "8.00",
    attrs: null,
  });
  // Already dispatched: must be skipped even though its fingerprint matches.
  await makePair(round2Id, "p-rating", specFor(2, "p-rating"), "rating");

  report = await detectReuse(db, round2Id);
});

describe("detectReuse", () => {
  it("returns the three-way classification counts", () => {
    expect(report).toEqual({ reused: 3, invalidated: 4, fresh: 1 });
  });

  it("reuse-finalizes pairs with unchanged fingerprints, citing the active label version", async () => {
    // p-same: unchanged fields → same fingerprint; active label is v2.
    const same = await pairOf(round2Id, "p-same");
    expect(same).toMatchObject({ status: "finalized", reuseFlag: 1, prevGrade: null, prevFingerprint: null });
    const sameJudgments = await judgmentsOf(same.id);
    expect(sameJudgments).toHaveLength(1);
    expect(sameJudgments[0]).toMatchObject({
      pairId: same.id,
      assignmentId: null,
      source: "reused",
      grade: 3,
      reason: "复用自第 2 版标签",
      judgeId: null,
    });

    // p-arb: label came from arbitration; reuse still cites version 1.
    const arb = await pairOf(round2Id, "p-arb");
    expect(arb).toMatchObject({ status: "finalized", reuseFlag: 1 });
    const arbJudgments = await judgmentsOf(arb.id);
    expect(arbJudgments).toHaveLength(1);
    expect(arbJudgments[0]).toMatchObject({
      source: "reused",
      grade: 1,
      reason: "复用自第 1 版标签",
      judgeId: null,
    });

    // p-attrs: only a NON-fingerprint field changed → fingerprint unchanged → reused.
    const attrs = await pairOf(round2Id, "p-attrs");
    expect(attrs).toMatchObject({ status: "finalized", reuseFlag: 1 });
    const attrsJudgments = await judgmentsOf(attrs.id);
    expect(attrsJudgments).toHaveLength(1);
    expect(attrsJudgments[0]).toMatchObject({ source: "reused", grade: 2 });
  });

  it("invalidates pairs whose configured fingerprint fields changed", async () => {
    for (const productId of ["p-title", "p-category", "p-price"]) {
      const pair = await pairOf(round2Id, productId);
      expect(pair).toMatchObject({
        status: "invalidated",
        reuseFlag: 0,
        prevGrade: 2,
        prevFingerprint: await fingerprintOf(productId, specFor(1, productId)),
      });
      expect(await judgmentsOf(pair.id)).toHaveLength(0);
    }
  });

  it("conservatively invalidates labels with a null fingerprint (pre-M3 data)", async () => {
    const pair = await pairOf(round2Id, "p-nullfp");
    expect(pair).toMatchObject({
      status: "invalidated",
      reuseFlag: 0,
      prevGrade: 2,
      prevFingerprint: null,
    });
    expect(await judgmentsOf(pair.id)).toHaveLength(0);
  });

  it("leaves pairs without any gold label pending and untouched", async () => {
    const pair = await pairOf(round2Id, "p-new");
    expect(pair).toMatchObject({
      status: "pending",
      reuseFlag: 0,
      prevGrade: null,
      prevFingerprint: null,
    });
    expect(await judgmentsOf(pair.id)).toHaveLength(0);
  });

  it("skips pairs that are not pending", async () => {
    const pair = await pairOf(round2Id, "p-rating");
    expect(pair).toMatchObject({ status: "rating", reuseFlag: 0 });
    expect(await judgmentsOf(pair.id)).toHaveLength(0);
  });

  it("never creates or supersedes gold labels", async () => {
    // 7 R1 finalizations + 1 re-finalization of p-same + 1 direct null-fp
    // insert = 9 rows; exactly one active per key, versions untouched.
    const all = await db
      .select()
      .from(goldLabels)
      .where(eq(goldLabels.projectId, projectId));
    expect(all).toHaveLength(9);

    const sameLabels = await labelsOf("p-same");
    expect(sameLabels).toHaveLength(2);
    const activeSame = sameLabels.filter((l) => l.active === 1);
    expect(activeSame).toHaveLength(1);
    expect(activeSame[0]).toMatchObject({ version: 2, grade: 3 });

    for (const productId of ["p-arb", "p-title", "p-category", "p-price", "p-attrs", "p-rating", "p-nullfp"]) {
      const labels = await labelsOf(productId);
      expect(labels).toHaveLength(1);
      expect(labels[0]).toMatchObject({ version: 1, active: 1 });
    }
  });

  it("is idempotent: a second run only re-counts the still-pending fresh pair", async () => {
    const again = await detectReuse(db, round2Id);
    expect(again).toEqual({ reused: 0, invalidated: 0, fresh: 1 });

    // No new judgments or pair transitions: reused pairs keep exactly one
    // judgment each, and the invalidated/fresh pairs keep zero.
    const reused = await pairOf(round2Id, "p-same");
    expect(await judgmentsOf(reused.id)).toHaveLength(1);
    const fresh = await pairOf(round2Id, "p-new");
    expect(fresh.status).toBe("pending");
    const invalidated = await pairOf(round2Id, "p-title");
    expect(invalidated.status).toBe("invalidated");
  });

  it("allows only one reused judgment when two detections race on the same pair", async () => {
    // The local D1 harness serializes writes, but Promise.all still exercises
    // the stale-read interleaving that previously inserted duplicate rows.
    const racingRoundId = await makeRound("round-concurrent-detection");
    const racingPairId = await makePair(racingRoundId, "p-same", specFor(2, "p-same"));

    const reports = await Promise.all([
      detectReuse(db, racingRoundId),
      detectReuse(db, racingRoundId),
    ]);

    expect(reports.reduce((sum, current) => sum + current.reused, 0)).toBe(1);
    const pair = await pairOf(racingRoundId, "p-same");
    expect(pair).toMatchObject({ status: "finalized", reuseFlag: 1 });
    expect(pair.id).toBe(racingPairId);
    expect(await judgmentsOf(racingPairId)).toHaveLength(1);
  });

  it("rejects an unknown round id", async () => {
    await expect(detectReuse(db, crypto.randomUUID())).rejects.toThrow("round not found");
  });
});
