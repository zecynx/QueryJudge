/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
} from "@queryjudge/core/db/schema";
import {
  computeMetrics,
  dcg,
  mrrAtK,
  ndcg,
  precisionAtK,
  resolveRoundGrades,
  type MetricOptions,
  type PairGrade,
  type QueryMeta,
} from "@queryjudge/core/judging/metrics";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

/**
 * Hand-computed fixture values (see plan Task 1 Step 1):
 *   F1 exp    NDCG@3 [3,0,2] = 8.5 / 8.892789260714373  = 0.95583058934618
 *   F1 linear NDCG@3 [3,0,2] = 4 / 4.2618595071429155   = 0.9385574520455129
 *   F2 linear NDCG@5 [1,3]   = 2.8927892607143724 / 3.6309297535714578
 *                             = 0.7967075809905066
 *   F6 qB exp NDCG@2 [0,1]   = 0.6309297535714575
 *   F6 weighted (100*1 + 1*0.6309297535714575)/101 = 0.9963458391442718
 *   F6 unweighted (1 + 0.6309297535714575)/2       = 0.8154648767857288
 */

describe("pure metric functions", () => {
  it("F1: computes DCG for both gain modes (log2 discount, rank from 1)", () => {
    expect(dcg([3, 0, 2], "exp")).toBeCloseTo(8.5, 10);
    expect(dcg([3, 0, 2], "linear")).toBeCloseTo(4, 10);
  });

  it("F1: computes NDCG@3 for both gain modes", () => {
    expect(ndcg([3, 0, 2], 3, "exp")).toBeCloseTo(0.95583058934618, 10);
    expect(ndcg([3, 0, 2], 3, "linear")).toBeCloseTo(0.9385574520455129, 10);
  });

  it("F2: truncates gracefully when pair count < k", () => {
    expect(ndcg([1, 3], 5, "linear")).toBeCloseTo(0.7967075809905066, 10);
    // denominator is min(k, pairCount) = 2 — no penalty for truncation
    expect(precisionAtK([1, 3], 5, 2)).toBeCloseTo(0.5, 10);
    expect(mrrAtK([1, 3], 5, 2)).toBeCloseTo(0.5, 10);
  });

  it("F3: returns ndcg 0 when IDCG = 0 (all-zero grades)", () => {
    expect(ndcg([0, 0, 0], 3, "exp")).toBe(0);
    expect(ndcg([0, 0], 2, "linear")).toBe(0);
  });

  it("F4: precision/mrr threshold semantics (grade >= threshold is relevant)", () => {
    const grades = [1, 3, 2];
    // threshold 2: only rank2 (grade 3) relevant within k=2
    expect(precisionAtK(grades, 2, 2)).toBeCloseTo(0.5, 10);
    expect(mrrAtK(grades, 2, 2)).toBeCloseTo(0.5, 10);
    // threshold 1: rank1 also relevant -> first relevant at rank 1
    expect(precisionAtK(grades, 2, 1)).toBeCloseTo(1, 10);
    expect(mrrAtK(grades, 2, 1)).toBeCloseTo(1, 10);
    // k=1: rank1 grade 1 below threshold 2 -> nothing relevant
    expect(precisionAtK(grades, 1, 2)).toBe(0);
    expect(mrrAtK(grades, 1, 2)).toBe(0);
    // no relevant pair at all -> mrr 0
    expect(mrrAtK([0, 0], 2, 1)).toBe(0);
    expect(precisionAtK([0, 0], 2, 1)).toBe(0);
  });
});

const OPTS_EXP: MetricOptions = {
  ks: [2],
  gain: "exp",
  weight: "frequency",
  relevanceThreshold: 2,
};

function grade(
  pairId: string,
  queryId: string,
  rank: number,
  g: number,
): PairGrade {
  return { pairId, queryId, rank, grade: g, source: "human_agreed" };
}

describe("computeMetrics", () => {
  // F6: qA frequency 100 with a single grade-3 pair (ndcg@2 = 1);
  // qB frequency 1 with ranks [0, 1] (ndcg@2 = 0.6309297535714575).
  const gradesF6: PairGrade[] = [
    grade("pa1", "qa", 1, 3),
    grade("pb1", "qb", 1, 0),
    grade("pb2", "qb", 2, 1),
  ];
  const metaF6 = new Map<string, QueryMeta>([
    ["qa", { text: "hot", category: "shoes", queryType: "nav", frequency: 100 }],
    ["qb", { text: "cold", category: null, queryType: null, frequency: 1 }],
  ]);

  it("F6: per-query metrics are computed for every k", () => {
    const { perQuery } = computeMetrics(gradesF6, metaF6, OPTS_EXP);
    const qa = perQuery.find((q) => q.queryId === "qa");
    const qb = perQuery.find((q) => q.queryId === "qb");
    expect(qa).toBeDefined();
    expect(qb).toBeDefined();
    expect(qa?.weight).toBe(100);
    expect(qb?.weight).toBe(1);
    expect(qa?.gradedPairs).toBe(1);
    expect(qb?.gradedPairs).toBe(2);
    expect(qa?.queryText).toBe("hot");
    expect(qa?.category).toBe("shoes");
    expect(qb?.category).toBeNull();
    expect(qa?.ndcg[2]).toBeCloseTo(1, 10);
    expect(qb?.ndcg[2]).toBeCloseTo(0.6309297535714575, 10);
    // precision@2 threshold 2: qA 1/1 = 1; qB 0/2 = 0
    expect(qa?.precision[2]).toBeCloseTo(1, 10);
    expect(qb?.precision[2]).toBe(0);
    // mrr@2: qA relevant at rank1 -> 1; qB grades 0,1 below threshold -> 0
    expect(qa?.mrr[2]).toBeCloseTo(1, 10);
    expect(qb?.mrr[2]).toBe(0);
  });

  it("F6: frequency weighting pulls the overall mean toward the hot query", () => {
    const { overall } = computeMetrics(gradesF6, metaF6, OPTS_EXP);
    expect(overall.ndcg[2]).toBeCloseTo(0.9963458391442718, 10);
    expect(overall.precision[2]).toBeCloseTo(100 / 101, 10);
    expect(overall.mrr[2]).toBeCloseTo(100 / 101, 10);
  });

  it("F6: weight 'none' is the plain arithmetic mean", () => {
    const { overall } = computeMetrics(gradesF6, metaF6, {
      ...OPTS_EXP,
      weight: "none",
    });
    expect(overall.ndcg[2]).toBeCloseTo(0.8154648767857288, 10);
  });

  it("treats a null frequency as weight 1", () => {
    const meta = new Map<string, QueryMeta>([
      ["qa", { text: "hot", category: null, queryType: null, frequency: null }],
      ["qb", { text: "cold", category: null, queryType: null, frequency: 3 }],
    ]);
    const { perQuery, overall } = computeMetrics(gradesF6, meta, OPTS_EXP);
    expect(perQuery.find((q) => q.queryId === "qa")?.weight).toBe(1);
    // (1*1 + 3*0.6309297535714575) / 4
    expect(overall.ndcg[2]).toBeCloseTo(0.7231973151785931, 10);
  });

  it("buckets only non-null category/queryType; null buckets are not created", () => {
    const { byCategory, byQueryType } = computeMetrics(
      gradesF6,
      metaF6,
      OPTS_EXP,
    );
    expect(Object.keys(byCategory)).toEqual(["shoes"]);
    expect(byCategory.shoes?.queries).toBe(1);
    expect(byCategory.shoes?.ndcg[2]).toBeCloseTo(1, 10);
    expect(Object.keys(byQueryType)).toEqual(["nav"]);
    expect(byQueryType.nav?.queries).toBe(1);
    expect(byQueryType.nav?.ndcg[2]).toBeCloseTo(1, 10);
  });

  it("returns null per k when no query contributes", () => {
    const { overall, perQuery } = computeMetrics([], new Map(), OPTS_EXP);
    expect(perQuery).toEqual([]);
    expect(overall.ndcg[2]).toBeNull();
    expect(overall.precision[2]).toBeNull();
    expect(overall.mrr[2]).toBeNull();
  });
});

describe("resolveRoundGrades", () => {
  let db: DrizzleDb;
  let roundId: string;
  let queryId: string;
  const pairIds: Record<string, string> = {};

  async function addPair(
    productId: string,
    rank: number,
    status: "pending" | "rating" | "finalized",
  ): Promise<string> {
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId: projectId,
      productId,
      title: `Product ${productId}`,
      fingerprint: `fp-${productId}`,
      roundId,
    });
    const pairId = crypto.randomUUID();
    await db.insert(pairs).values({
      id: pairId,
      roundId,
      queryId,
      productId,
      snapshotId,
      rank,
      status,
    });
    return pairId;
  }

  async function addJudgment(
    pairId: string,
    source: "human" | "arbitration" | "reused" | "resample",
    gradeValue: number,
    createdAt?: Date,
  ): Promise<void> {
    await db.insert(judgments).values({
      id: crypto.randomUUID(),
      pairId,
      source,
      grade: gradeValue,
      ...(createdAt ? { createdAt } : {}),
    });
  }

  let projectId = "";

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    db = createDb(env);

    const tenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: tenantId, name: "Metrics Tenant" });
    projectId = crypto.randomUUID();
    await db.insert(projects).values({
      id: projectId,
      tenantId,
      name: "metrics-project",
    });
    queryId = crypto.randomUUID();
    await db.insert(queries).values({
      id: queryId,
      projectId,
      text: "metrics query",
      hash: `hash-${projectId}`,
    });
    roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "metrics-round",
      status: "done",
    });

    // F5: four priority cases + exclusions.
    // A: human agreement + TWO arbitrations -> latest arbitration wins.
    pairIds.a = await addPair("prod-a", 1, "finalized");
    await addJudgment(pairIds.a, "human", 2);
    await addJudgment(pairIds.a, "human", 2);
    await addJudgment(pairIds.a, "arbitration", 1, new Date(2024, 0, 1));
    await addJudgment(pairIds.a, "arbitration", 3, new Date(2024, 0, 2));

    // B: human + reused -> reused wins over human.
    pairIds.b = await addPair("prod-b", 2, "finalized");
    await addJudgment(pairIds.b, "human", 2);
    await addJudgment(pairIds.b, "reused", 1);

    // C: dual human agreement only.
    pairIds.c = await addPair("prod-c", 3, "finalized");
    await addJudgment(pairIds.c, "human", 2);
    await addJudgment(pairIds.c, "human", 2);

    // D: human + resample -> resample never participates, human wins.
    pairIds.d = await addPair("prod-d", 4, "finalized");
    await addJudgment(pairIds.d, "human", 1);
    await addJudgment(pairIds.d, "resample", 3);

    // E: resample only -> no final grade, excluded.
    pairIds.e = await addPair("prod-e", 5, "finalized");
    await addJudgment(pairIds.e, "resample", 3);

    // F: not finalized -> excluded even with a human judgment.
    pairIds.f = await addPair("prod-f", 6, "rating");
    await addJudgment(pairIds.f, "human", 3);
  });

  it("F5: resolves final grades by arbitration > reused > human, excluding resample", async () => {
    const grades = await resolveRoundGrades(db, roundId);
    const byPair = new Map(grades.map((g) => [g.pairId, g]));

    expect(byPair.get(pairIds.a)).toMatchObject({
      queryId,
      rank: 1,
      grade: 3,
      source: "arbitration",
    });
    expect(byPair.get(pairIds.b)).toMatchObject({
      rank: 2,
      grade: 1,
      source: "reused",
    });
    expect(byPair.get(pairIds.c)).toMatchObject({
      rank: 3,
      grade: 2,
      source: "human_agreed",
    });
    expect(byPair.get(pairIds.d)).toMatchObject({
      rank: 4,
      grade: 1,
      source: "human_agreed",
    });
    // resample-only pair has no final grade; unfinalized pair excluded.
    expect(byPair.has(pairIds.e)).toBe(false);
    expect(byPair.has(pairIds.f)).toBe(false);
    expect(grades).toHaveLength(4);
  });

  it("feeds resolved grades into computeMetrics end to end", async () => {
    const grades = await resolveRoundGrades(db, roundId);
    const meta = new Map<string, QueryMeta>([
      [
        queryId,
        { text: "metrics query", category: null, queryType: null, frequency: null },
      ],
    ]);
    const { perQuery, overall } = computeMetrics(grades, meta, {
      ks: [4],
      gain: "linear",
      weight: "frequency",
      relevanceThreshold: 2,
    });
    expect(perQuery).toHaveLength(1);
    expect(perQuery[0]?.gradedPairs).toBe(4);
    // grades by rank: [3, 1, 2, 1] linear; ideal [3, 2, 1, 1]
    // DCG  = 3 + 1/log2(3) + 2/log2(4) + 1/log2(5) = 5.061606311644851
    // IDCG = 3 + 2/log2(3) + 1/log2(4) + 1/log2(5) = 5.192536065216308
    expect(perQuery[0]?.ndcg[4]).toBeCloseTo(0.9747850083413906, 10);
    expect(overall.ndcg[4]).toBeCloseTo(0.9747850083413906, 10);
  });
});

describe("resolveRoundGrades — LLM vote composition (M7)", () => {
  let db: DrizzleDb;
  let projectId = "";
  let roundId = "";
  let queryId = "";
  const pairIds: Record<string, string> = {};

  async function addPair(
    productId: string,
    rank: number,
    status: "pending" | "rating" | "finalized",
  ): Promise<string> {
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId,
      productId,
      title: `Product ${productId}`,
      fingerprint: `fp-${productId}`,
      roundId,
    });
    const pairId = crypto.randomUUID();
    await db.insert(pairs).values({
      id: pairId,
      roundId,
      queryId,
      productId,
      snapshotId,
      rank,
      status,
    });
    return pairId;
  }

  async function addJudgment(
    pairId: string,
    source: "human" | "arbitration" | "reused" | "resample" | "llm",
    gradeValue: number,
    createdAt?: Date,
  ): Promise<void> {
    await db.insert(judgments).values({
      id: crypto.randomUUID(),
      pairId,
      source,
      grade: gradeValue,
      ...(createdAt ? { createdAt } : {}),
    });
  }

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    db = createDb(env);

    const tenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: tenantId, name: "LLM Metrics Tenant" });
    projectId = crypto.randomUUID();
    await db.insert(projects).values({
      id: projectId,
      tenantId,
      name: "llm-metrics-project",
    });
    queryId = crypto.randomUUID();
    await db.insert(queries).values({
      id: queryId,
      projectId,
      text: "llm metrics query",
      hash: `hash-${projectId}`,
    });
    roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "llm-metrics-round",
      status: "done",
    });

    // One finalized pair per coverage bucket.
    // reused: automatic label reuse.
    pairIds.reused = await addPair("prod-reused", 1, "finalized");
    await addJudgment(pairIds.reused, "reused", 2);

    // human_agreed: dual human agreement.
    pairIds.humanAgreed = await addPair("prod-human", 2, "finalized");
    await addJudgment(pairIds.humanAgreed, "human", 3);
    await addJudgment(pairIds.humanAgreed, "human", 3);

    // human_llm: one human + one llm vote agreeing on 3 (llm vote is latest).
    pairIds.humanLlm = await addPair("prod-human-llm", 3, "finalized");
    await addJudgment(pairIds.humanLlm, "human", 3, new Date(2024, 0, 1));
    await addJudgment(pairIds.humanLlm, "llm", 3, new Date(2024, 0, 2));

    // llm: two agreeing llm votes.
    pairIds.llm = await addPair("prod-llm", 4, "finalized");
    await addJudgment(pairIds.llm, "llm", 2, new Date(2024, 0, 1));
    await addJudgment(pairIds.llm, "llm", 2, new Date(2024, 0, 2));

    // arbitration: disagreeing human/llm votes settled by arbitration.
    pairIds.arbitration = await addPair("prod-arb", 5, "finalized");
    await addJudgment(pairIds.arbitration, "human", 1);
    await addJudgment(pairIds.arbitration, "llm", 3);
    await addJudgment(pairIds.arbitration, "arbitration", 2);
  });

  it("derives the pair source from the vote composition", async () => {
    const grades = await resolveRoundGrades(db, roundId);
    const byPair = new Map(grades.map((g) => [g.pairId, g]));

    expect(byPair.get(pairIds.reused)).toMatchObject({
      grade: 2,
      source: "reused",
    });
    expect(byPair.get(pairIds.humanAgreed)).toMatchObject({
      grade: 3,
      source: "human_agreed",
    });
    // Grade resolution is source-agnostic: human 3 + llm 3 -> grade 3 even
    // though the latest vote is the llm one.
    expect(byPair.get(pairIds.humanLlm)).toMatchObject({
      grade: 3,
      source: "human_llm",
    });
    expect(byPair.get(pairIds.llm)).toMatchObject({
      grade: 2,
      source: "llm",
    });
    expect(byPair.get(pairIds.arbitration)).toMatchObject({
      grade: 2,
      source: "arbitration",
    });
    expect(grades).toHaveLength(5);
  });
});
