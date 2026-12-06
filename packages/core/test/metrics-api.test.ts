import { SELF, applyD1Migrations, env, createDb } from "./helpers";
import type { Database, Env } from "./helpers";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import {
  evalRounds,
  judgments,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  resampleRecords,
  tenants,
  users,
  type MembershipRole,
} from "../src/db/schema";

const BASE = "http://example.com";

/**
 * Hand-computed fixture values (levels=4, default threshold max(1,4-2)=2):
 *   q1 grades by rank [3,0,2,1] exp  NDCG@5 = 8.930676558073393/9.392789260714372
 *                                    = 0.9508013338940989
 *   q2 grades by rank [1,3]     exp  NDCG@5 = 5.416508275000202/7.630929753571457
 *                                    = 0.7098097413968655
 *   overall (frequency 100:1)        = 0.9484152785228392
 *   overall (weight none)            = 0.8303055376454822
 *   q1 linear NDCG@5 = 4.430676558073393/4.761859507142915 = 0.9304509197357168
 *   q2 linear NDCG@5 (F2 lock)                               = 0.7967075809905066
 * k=10/20 slice beyond the 4/2 pairs, so NDCG@5 = NDCG@10 = NDCG@20 per query.
 */

interface MetricsBody {
  round_id: string;
  status: string;
  graded_pairs: number;
  total_pairs: number;
  ks: number[];
  gain: string;
  weight: string;
  relevance_threshold: number;
  overall: {
    ndcg: Record<string, number | null>;
    precision: Record<string, number | null>;
    mrr: Record<string, number | null>;
  };
  by_category: Record<string, { queries: number; ndcg: Record<string, number | null> }>;
  by_query_type: Record<string, { queries: number; ndcg: Record<string, number | null> }>;
  coverage: {
    reused: number;
    human_agreed: number;
    human_llm: number;
    llm: number;
    arbitration: number;
    resample_overturns: number;
  };
  per_query?: Array<{
    query_id: string;
    query_text: string;
    ndcg: Record<string, number>;
  }>;
}

let db: Database;
let tenantId = "";

let mainRoundId = "";
let mainQ1Id = "";
let mainQ2Id = "";
let partialRoundId = "";
let emptyRoundId = "";
let wideRoundId = ""; // levels=6 project
let llmMixRoundId = ""; // one finalized pair per coverage bucket (M7)

let cmpRoundAId = "";
let cmpRoundBId = "";
let cmpQ1Id = ""; // in both rounds, improves
let cmpQ2Id = ""; // in both rounds, declines
let cmpQOnlyAId = ""; // only in round A
let cmpQOnlyBId = ""; // only in round B

let drillRoundId = "";
let drillOtherRoundId = "";
let drillQ1Id = "";
let drillQ2Id = "";
let drillP1Id = ""; // dq1 rank1: human_agreed + resample trail
let drillP4Id = ""; // dq1 rank4: unfinalized (rating)
let drillP5Id = ""; // dq1 rank5: pending, no judgments
let otherRoundPairId = ""; // same query, other round — must never leak

let drillBigRoundId = ""; // 105-pair query: exercises IN-list chunking
let drillBigQId = "";
let drillBigLastPairId = ""; // second-chunk pair with judgments + resample

let pmCookie = "";
let adminCookie = "";
let raterCookie = "";
let arbitratorCookie = "";
let outsiderCookie = "";

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name: email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId: forTenant,
    role,
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  return { userId, cookie: `re_session=${token}` };
}

async function makeProject(
  name: string,
  gradingConfig?: Record<string, unknown>,
): Promise<string> {
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({
    id: projectId,
    tenantId,
    name,
    ...(gradingConfig ? { gradingConfig: JSON.stringify(gradingConfig) } : {}),
  });
  return projectId;
}

async function makeQuery(
  projectId: string,
  text: string,
  meta: { category?: string; queryType?: string; frequency?: number } = {},
): Promise<string> {
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text,
    hash: `hash-${queryId}`,
    category: meta.category ?? null,
    queryType: meta.queryType ?? null,
    frequency: meta.frequency ?? null,
  });
  return queryId;
}

async function makeRound(
  projectId: string,
  name: string,
  status: "draft" | "rating" | "arbitrating" | "done",
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(evalRounds).values({ id, projectId, name, status });
  return id;
}

async function makePair(
  projectId: string,
  roundId: string,
  queryId: string,
  productId: string,
  rank: number,
  status: "pending" | "rating" | "arbitration" | "finalized" = "finalized",
  snapshotMeta: {
    category?: string;
    imageUrl?: string;
    price?: string;
    attrs?: unknown;
  } = {},
): Promise<string> {
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: `Product ${productId}`,
    category: snapshotMeta.category ?? null,
    imageUrl: snapshotMeta.imageUrl ?? null,
    price: snapshotMeta.price ?? null,
    attrs:
      snapshotMeta.attrs === undefined ? null : JSON.stringify(snapshotMeta.attrs),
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
  grade: number,
): Promise<void> {
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    source,
    grade,
  });
}

/** Judgment with the audit fields the drill-down endpoint exposes. */
async function addDrillJudgment(
  pairId: string,
  source: "human" | "arbitration" | "reused" | "resample",
  grade: number,
  extra: { judgeId?: string; reason?: string; createdAt: Date },
): Promise<void> {
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    source,
    grade,
    judgeId: extra.judgeId ?? null,
    reason: extra.reason ?? null,
    createdAt: extra.createdAt,
  });
}

function fetchMetrics(
  roundId: string,
  cookie?: string,
  query = "",
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${roundId}/metrics${query}`, {
    headers: cookie ? { cookie } : {},
  });
}

function fetchCompare(
  a: string,
  b: string,
  cookie?: string,
  query = "",
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${a}/compare/${b}${query}`, {
    headers: cookie ? { cookie } : {},
  });
}

interface CompareBody {
  a: { round_id: string; name: string; overall_ndcg_at_k: number | null };
  b: { round_id: string; name: string; overall_ndcg_at_k: number | null };
  k: number;
  shared_queries: number;
  per_query: Array<{
    query_id: string;
    query_text: string;
    a: number | null;
    b: number | null;
    delta: number | null;
  }>;
}

function fetchDrill(
  roundId: string,
  queryId: string,
  cookie?: string,
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${roundId}/queries/${queryId}/judgments`, {
    headers: cookie ? { cookie } : {},
  });
}

interface DrillBody {
  query: {
    id: string;
    text: string;
    category: string | null;
    query_type: string | null;
    frequency: number | null;
  };
  pairs: Array<{
    pair_id: string;
    rank: number;
    product: {
      product_id: string;
      title: string;
      category: string | null;
      image_url: string | null;
      price: string | null;
      attrs: unknown;
    };
    final_grade: number | null;
    final_source: string | null;
    judgments: Array<{
      source: string;
      grade: number;
      reason: string | null;
      judge_name: string | null;
      created_at: string;
    }>;
    resample: {
      original_grade: number;
      regrade: number;
      overturned: boolean;
    } | null;
  }>;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Metrics API Tenant" });
  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Metrics API Other" });

  pmCookie = (await makeUser("pm@example.com", "project_manager", tenantId)).cookie;
  adminCookie = (await makeUser("admin@example.com", "tenant_admin", tenantId)).cookie;
  raterCookie = (await makeUser("rater@example.com", "rater", tenantId)).cookie;
  arbitratorCookie = (await makeUser("arb@example.com", "arbitrator", tenantId)).cookie;
  outsiderCookie = (await makeUser("outsider@example.com", "project_manager", otherTenantId)).cookie;

  // --- Main round: all three finalization sources over two queries -------
  const projectId = await makeProject("metrics-main");
  const q1 = await makeQuery(projectId, "iphone 15", {
    category: "electronics",
    queryType: "navigational",
    frequency: 100,
  });
  const q2 = await makeQuery(projectId, "running shoes", {
    category: "fashion",
    queryType: "navigational",
    frequency: 1,
  });
  mainRoundId = await makeRound(projectId, "main", "done");
  mainQ1Id = q1;
  mainQ2Id = q2;

  // q1, rank1: dual human agreement on 3 -> human_agreed.
  const q1p1 = await makePair(projectId, mainRoundId, q1, "m-q1-p1", 1);
  await addJudgment(q1p1, "human", 3);
  await addJudgment(q1p1, "human", 3);
  // q1, rank2: disagreement settled by arbitration -> arbitration, grade 0.
  const q1p2 = await makePair(projectId, mainRoundId, q1, "m-q1-p2", 2);
  await addJudgment(q1p2, "human", 1);
  await addJudgment(q1p2, "human", 2);
  await addJudgment(q1p2, "arbitration", 0);
  // q1, rank3: reused gold label -> reused, grade 2.
  const q1p3 = await makePair(projectId, mainRoundId, q1, "m-q1-p3", 3);
  await addJudgment(q1p3, "reused", 2);
  // q1, rank4: dual human agreement on 1 -> human_agreed.
  const q1p4 = await makePair(projectId, mainRoundId, q1, "m-q1-p4", 4);
  await addJudgment(q1p4, "human", 1);
  await addJudgment(q1p4, "human", 1);

  // q2, rank1: reused grade 1; rank2: human agreement grade 3.
  const q2p1 = await makePair(projectId, mainRoundId, q2, "m-q2-p1", 1);
  await addJudgment(q2p1, "reused", 1);
  const q2p2 = await makePair(projectId, mainRoundId, q2, "m-q2-p2", 2);
  await addJudgment(q2p2, "human", 3);
  await addJudgment(q2p2, "human", 3);

  // Resample records: 2 overturned + 1 upheld on the main round; 1 overturned
  // on another round must not leak into the main round's count.
  for (const [i, overturned] of [1, 1, 0].entries()) {
    await db.insert(resampleRecords).values({
      id: crypto.randomUUID(),
      roundId: mainRoundId,
      pairId: q1p1,
      originalGrade: 1,
      regrade: 3,
      overturned,
      createdAt: new Date(Date.UTC(2026, 10, 21, i)),
    });
  }
  const otherRound = await makeRound(projectId, "other", "done");
  await db.insert(resampleRecords).values({
    id: crypto.randomUUID(),
    roundId: otherRound,
    pairId: q1p1,
    originalGrade: 1,
    regrade: 2,
    overturned: 1,
  });

  // --- Partial round: 1 of 3 pairs finalized ------------------------------
  const q3 = await makeQuery(projectId, "partial query", { frequency: 3 });
  partialRoundId = await makeRound(projectId, "partial", "rating");
  const pp1 = await makePair(projectId, partialRoundId, q3, "m-p-p1", 1, "finalized");
  await addJudgment(pp1, "human", 2);
  await addJudgment(pp1, "human", 2);
  const pp2 = await makePair(projectId, partialRoundId, q3, "m-p-p2", 2, "rating");
  await addJudgment(pp2, "human", 3); // unfinalized: never counts
  await makePair(projectId, partialRoundId, q3, "m-p-p3", 3, "pending");

  // --- Empty round: no pairs at all ---------------------------------------
  emptyRoundId = await makeRound(projectId, "empty", "draft");

  // --- LLM-mix round (M7): one finalized pair per coverage bucket ---------
  // Grades by rank: [2, 3, 3, 2, 2]; every grade >= default threshold 2, so
  // precision@5 = mrr@5 = 1 regardless of which vote source supplied it.
  const q4 = await makeQuery(projectId, "llm mix query", { frequency: 2 });
  llmMixRoundId = await makeRound(projectId, "llm-mix", "done");
  const mp1 = await makePair(projectId, llmMixRoundId, q4, "m-l-p1", 1);
  await addJudgment(mp1, "reused", 2);
  const mp2 = await makePair(projectId, llmMixRoundId, q4, "m-l-p2", 2);
  await addJudgment(mp2, "human", 3);
  await addJudgment(mp2, "human", 3);
  const mp3 = await makePair(projectId, llmMixRoundId, q4, "m-l-p3", 3);
  await addJudgment(mp3, "human", 3);
  await addJudgment(mp3, "llm", 3);
  const mp4 = await makePair(projectId, llmMixRoundId, q4, "m-l-p4", 4);
  await addJudgment(mp4, "llm", 2);
  await addJudgment(mp4, "llm", 2);
  const mp5 = await makePair(projectId, llmMixRoundId, q4, "m-l-p5", 5);
  await addJudgment(mp5, "human", 1);
  await addJudgment(mp5, "llm", 3);
  await addJudgment(mp5, "arbitration", 2);

  // --- Wide-scale project: levels=6 -> default threshold max(1,6-2)=4 -----
  const wideProjectId = await makeProject("metrics-wide", { levels: 6 });
  const wq = await makeQuery(wideProjectId, "wide query", {
    category: "wide",
    frequency: 5,
  });
  wideRoundId = await makeRound(wideProjectId, "wide", "done");
  const wp1 = await makePair(wideProjectId, wideRoundId, wq, "w-p1", 1);
  await addJudgment(wp1, "human", 3);
  await addJudgment(wp1, "human", 3);

  // --- Comparison fixture: two rounds in one project ----------------------
  // Hand-computed (exp gain, levels=4; ≤2 pairs/query so k≥2 slices all):
  //   cmpQ1 A [0,3] NDCG = 4.416508275000202/7       = 0.6309297535714574
  //   cmpQ1 B [3,3] NDCG                             = 1
  //   cmpQ2 A [3,3] NDCG                             = 1
  //   cmpQ2 B [1,3] NDCG = 5.416508275000202/7.630929753571457
  //                                                    = 0.7098097413968655
  //   cmpQOnlyA A [2] NDCG = 1;  cmpQOnlyB B [3] NDCG = 1
  //   overall A (freq 10:1:1) = 8.309297535714574/12 = 0.6924414613095478
  //   overall B (freq 10:1:1) = 11.709809741396866/12 = 0.9758174784497388
  const cmpProjectId = await makeProject("metrics-compare");
  cmpQ1Id = await makeQuery(cmpProjectId, "compare alpha", { frequency: 10 });
  cmpQ2Id = await makeQuery(cmpProjectId, "compare beta", { frequency: 1 });
  cmpQOnlyAId = await makeQuery(cmpProjectId, "compare only-a", { frequency: 1 });
  cmpQOnlyBId = await makeQuery(cmpProjectId, "compare only-b", { frequency: 1 });
  cmpRoundAId = await makeRound(cmpProjectId, "cmp-a", "done");
  cmpRoundBId = await makeRound(cmpProjectId, "cmp-b", "done");

  const cmpGrades: Array<[string, string, string, number[]]> = [
    // [roundId, queryId, product prefix, grades by rank]
    [cmpRoundAId, cmpQ1Id, "ca-q1", [0, 3]],
    [cmpRoundBId, cmpQ1Id, "cb-q1", [3, 3]],
    [cmpRoundAId, cmpQ2Id, "ca-q2", [3, 3]],
    [cmpRoundBId, cmpQ2Id, "cb-q2", [1, 3]],
    [cmpRoundAId, cmpQOnlyAId, "ca-qa", [2]],
    [cmpRoundBId, cmpQOnlyBId, "cb-qb", [3]],
  ];
  for (const [roundId, queryId, prefix, grades] of cmpGrades) {
    for (const [i, grade] of grades.entries()) {
      const pairId = await makePair(cmpProjectId, roundId, queryId, `${prefix}-p${i + 1}`, i + 1);
      await addJudgment(pairId, "human", grade);
      await addJudgment(pairId, "human", grade);
    }
  }

  // --- Drill-down fixture (Task 4) ----------------------------------------
  // One round, two queries; dq1 exercises every pair shape the endpoint
  // serializes. Distinct hourly created_at values keep the judgment order
  // deterministic under D1's second-precision timestamps.
  //   dq1 rank1: human 2/2 (+ audit resample judgment) -> final 2 human_agreed
  //   dq1 rank2: human 1 vs 3, arbitration 1          -> final 1 arbitration
  //   dq1 rank3: reused 3 (no judge)                  -> final 3 reused
  //   dq1 rank4: rating, one human judgment           -> unfinalized (nulls)
  //   dq1 rank5: pending, no judgments                -> unfinalized (nulls)
  //   dq2 rank1: human 3/3                            -> final 3 human_agreed
  const drillProjectId = await makeProject("metrics-drill");
  drillQ1Id = await makeQuery(drillProjectId, "drill alpha", {
    category: "drill-cat",
    queryType: "navigational",
    frequency: 7,
  });
  drillQ2Id = await makeQuery(drillProjectId, "drill beta", { frequency: 1 });
  drillRoundId = await makeRound(drillProjectId, "drill", "done");
  drillOtherRoundId = await makeRound(drillProjectId, "drill-other", "done");

  const ritaId = (await makeUser("rita@example.com", "rater", tenantId)).userId;
  const rajId = (await makeUser("raj@example.com", "rater", tenantId)).userId;
  const arleneId = (await makeUser("arlene@example.com", "arbitrator", tenantId)).userId;
  const T = (hour: number) => new Date(Date.UTC(2026, 10, 25, hour));

  drillP1Id = await makePair(
    drillProjectId,
    drillRoundId,
    drillQ1Id,
    "d-q1-p1",
    1,
    "finalized",
    {
      category: "phones",
      imageUrl: "https://img.example.com/p1.png",
      price: "9.99",
      attrs: { color: "black", size: "M" },
    },
  );
  await addDrillJudgment(drillP1Id, "human", 2, { judgeId: ritaId, createdAt: T(1) });
  await addDrillJudgment(drillP1Id, "human", 2, {
    judgeId: rajId,
    reason: "matches intent",
    createdAt: T(2),
  });
  // Audit-only resample judgment: listed, but never the final grade source.
  await addDrillJudgment(drillP1Id, "resample", 0, {
    judgeId: rajId,
    reason: "stale title",
    createdAt: T(3),
  });
  // Two resample records on this round (latest wins) plus an even newer one
  // on the other round (must be ignored — round_id mismatch).
  await db.insert(resampleRecords).values({
    id: crypto.randomUUID(),
    roundId: drillRoundId,
    pairId: drillP1Id,
    originalGrade: 2,
    regrade: 2,
    overturned: 0,
    createdAt: T(4),
  });
  await db.insert(resampleRecords).values({
    id: crypto.randomUUID(),
    roundId: drillRoundId,
    pairId: drillP1Id,
    originalGrade: 2,
    regrade: 0,
    overturned: 1,
    createdAt: T(5),
  });
  await db.insert(resampleRecords).values({
    id: crypto.randomUUID(),
    roundId: drillOtherRoundId,
    pairId: drillP1Id,
    originalGrade: 2,
    regrade: 3,
    overturned: 1,
    createdAt: T(6),
  });

  const drillP2Id = await makePair(drillProjectId, drillRoundId, drillQ1Id, "d-q1-p2", 2);
  await addDrillJudgment(drillP2Id, "human", 1, { judgeId: ritaId, createdAt: T(1) });
  await addDrillJudgment(drillP2Id, "human", 3, { judgeId: rajId, createdAt: T(2) });
  await addDrillJudgment(drillP2Id, "arbitration", 1, {
    judgeId: arleneId,
    reason: "off-topic",
    createdAt: T(3),
  });

  const drillP3Id = await makePair(drillProjectId, drillRoundId, drillQ1Id, "d-q1-p3", 3);
  await addDrillJudgment(drillP3Id, "reused", 3, { createdAt: T(1) });

  drillP4Id = await makePair(drillProjectId, drillRoundId, drillQ1Id, "d-q1-p4", 4, "rating");
  await addDrillJudgment(drillP4Id, "human", 1, { judgeId: ritaId, createdAt: T(1) });

  drillP5Id = await makePair(drillProjectId, drillRoundId, drillQ1Id, "d-q1-p5", 5, "pending");

  const drillQ2P1Id = await makePair(drillProjectId, drillRoundId, drillQ2Id, "d-q2-p1", 1);
  await addDrillJudgment(drillQ2P1Id, "human", 3, { judgeId: rajId, createdAt: T(1) });
  await addDrillJudgment(drillQ2P1Id, "human", 3, { judgeId: ritaId, createdAt: T(2) });

  // Same query in another round of the same project: never leaks into the
  // drill round's response (and vice versa).
  otherRoundPairId = await makePair(drillProjectId, drillOtherRoundId, drillQ1Id, "d-x-p1", 1);
  await addDrillJudgment(otherRoundPairId, "human", 0, { judgeId: ritaId, createdAt: T(1) });
  await addDrillJudgment(otherRoundPairId, "human", 0, { judgeId: rajId, createdAt: T(2) });

  // --- Chunked drill-down fixture (D1 100-bound-variable regression) ------
  // 105 pairs in one query push both drill-down IN-lists (judgments, and
  // resample_records + round_id) past D1's ~100 bound-variable cap; without
  // chunking the endpoint 500s. All pairs are finalized with a human grade
  // of 2; the rank-105 pair (second chunk) additionally carries a second
  // judgment (merge must keep ascending order) and an overturned resample
  // record (merge must mount it).
  const bigProjectId = await makeProject("metrics-drill-big");
  drillBigQId = await makeQuery(bigProjectId, "drill big", { frequency: 1 });
  drillBigRoundId = await makeRound(bigProjectId, "drill-big", "done");
  const TB = (minute: number) => new Date(Date.UTC(2026, 10, 26, 0, minute));
  for (let rank = 1; rank <= 105; rank++) {
    const pairId = await makePair(
      bigProjectId,
      drillBigRoundId,
      drillBigQId,
      `big-p${rank}`,
      rank,
    );
    await addDrillJudgment(pairId, "human", 2, {
      judgeId: ritaId,
      createdAt: TB(rank),
    });
    if (rank === 105) {
      drillBigLastPairId = pairId;
      await addDrillJudgment(pairId, "human", 2, {
        judgeId: rajId,
        createdAt: TB(120),
      });
      await db.insert(resampleRecords).values({
        id: crypto.randomUUID(),
        roundId: drillBigRoundId,
        pairId,
        originalGrade: 1,
        regrade: 2,
        overturned: 1,
        createdAt: TB(130),
      });
    }
  }
});

describe("GET /api/rounds/:id/metrics", () => {
  it("returns metrics and coverage for a fully graded round (PM)", async () => {
    const res = await fetchMetrics(mainRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();

    expect(Object.keys(body).sort()).toEqual(
      [
        "round_id",
        "status",
        "graded_pairs",
        "total_pairs",
        "ks",
        "gain",
        "weight",
        "relevance_threshold",
        "overall",
        "by_category",
        "by_query_type",
        "coverage",
      ].sort(),
    );

    expect(body.round_id).toBe(mainRoundId);
    expect(body.status).toBe("done");
    expect(body.graded_pairs).toBe(6);
    expect(body.total_pairs).toBe(6);
    // Defaults: k=5,10,20, gain=exp, weight=frequency, threshold=levels-2=2.
    expect(body.ks).toEqual([5, 10, 20]);
    expect(body.gain).toBe("exp");
    expect(body.weight).toBe("frequency");
    expect(body.relevance_threshold).toBe(2);

    // 4 and 2 pairs per query, so all k slice the whole ranked list.
    expect(body.overall.ndcg["5"]).toBeCloseTo(0.9484152785228392, 10);
    expect(body.overall.ndcg["10"]).toBeCloseTo(0.9484152785228392, 10);
    expect(body.overall.ndcg["20"]).toBeCloseTo(0.9484152785228392, 10);
    // precision@k threshold 2: q1 [3,0,2,1] -> 2/4; q2 [1,3] -> 1/2.
    expect(body.overall.precision["5"]).toBeCloseTo(0.5, 10);
    // mrr@k: q1 first relevant at rank1 -> 1; q2 at rank2 -> 0.5.
    expect(body.overall.mrr["5"]).toBeCloseTo(0.995049504950495, 10);

    expect(body.by_category).toEqual({
      electronics: {
        queries: 1,
        ndcg: {
          "5": expect.closeTo(0.9508013338940989, 10),
          "10": expect.closeTo(0.9508013338940989, 10),
          "20": expect.closeTo(0.9508013338940989, 10),
        },
      },
      fashion: {
        queries: 1,
        ndcg: {
          "5": expect.closeTo(0.7098097413968655, 10),
          "10": expect.closeTo(0.7098097413968655, 10),
          "20": expect.closeTo(0.7098097413968655, 10),
        },
      },
    });
    expect(body.by_query_type).toEqual({
      navigational: {
        queries: 2,
        ndcg: {
          "5": expect.closeTo(0.9484152785228392, 10),
          "10": expect.closeTo(0.9484152785228392, 10),
          "20": expect.closeTo(0.9484152785228392, 10),
        },
      },
    });

    expect(body.coverage).toEqual({
      reused: 2,
      human_agreed: 3,
      human_llm: 0,
      llm: 0,
      arbitration: 1,
      resample_overturns: 2,
    });
  });

  it("allows tenant_admin", async () => {
    const res = await fetchMetrics(mainRoundId, adminCookie);
    expect(res.status).toBe(200);
  });

  it("rejects raters and arbitrators with 403", async () => {
    for (const cookie of [raterCookie, arbitratorCookie]) {
      const res = await fetchMetrics(mainRoundId, cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
    }
  });

  it("returns 404 for a cross-tenant PM and unknown rounds", async () => {
    const cross = await fetchMetrics(mainRoundId, outsiderCookie);
    expect(cross.status).toBe(404);
    expect(await cross.json()).toEqual({ error: "not_found" });

    const missing = await fetchMetrics(crypto.randomUUID(), pmCookie);
    expect(missing.status).toBe(404);
  });

  it("returns 401 without a session", async () => {
    const res = await fetchMetrics(mainRoundId);
    expect(res.status).toBe(401);
  });

  it("honours k (comma-separated, deduped, sorted)", async () => {
    const res = await fetchMetrics(mainRoundId, pmCookie, "?k=10,5,5");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.ks).toEqual([5, 10]);
    expect(Object.keys(body.overall.ndcg).sort()).toEqual(["10", "5"]);
    expect(Object.keys(body.overall.precision).sort()).toEqual(["10", "5"]);
    expect(Object.keys(body.overall.mrr).sort()).toEqual(["10", "5"]);
    expect(Object.keys(body.by_category.electronics!.ndcg).sort()).toEqual(["10", "5"]);
  });

  it("honours gain=linear", async () => {
    const res = await fetchMetrics(mainRoundId, pmCookie, "?gain=linear&k=5");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.gain).toBe("linear");
    expect(body.overall.ndcg["5"]).toBeCloseTo(0.9291267282629919, 10);
    expect(body.by_category.fashion?.ndcg["5"]).toBeCloseTo(0.7967075809905066, 10);
  });

  it("honours weight=none (plain arithmetic mean)", async () => {
    const res = await fetchMetrics(mainRoundId, pmCookie, "?weight=none&k=5");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.weight).toBe("none");
    expect(body.overall.ndcg["5"]).toBeCloseTo(0.8303055376454822, 10);
  });

  it("honours relevance_threshold", async () => {
    const res = await fetchMetrics(mainRoundId, pmCookie, "?relevance_threshold=1&k=5");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.relevance_threshold).toBe(1);
    // precision@5: q1 [3,0,2,1] -> 3/4; q2 [1,3] -> 2/2; weighted (75+1)/101.
    expect(body.overall.precision["5"]).toBeCloseTo(0.7524752475247525, 10);
    // mrr@5: both queries relevant at rank1 -> 1.
    expect(body.overall.mrr["5"]).toBeCloseTo(1, 10);
    // NDCG is threshold-independent.
    expect(body.overall.ndcg["5"]).toBeCloseTo(0.9484152785228392, 10);
  });

  it("adds per_query rows only when requested", async () => {
    const plain = await fetchMetrics(mainRoundId, pmCookie, "?k=5");
    const plainBody = await plain.json<MetricsBody>();
    expect(plainBody).not.toHaveProperty("per_query");

    const res = await fetchMetrics(mainRoundId, pmCookie, "?k=5&per_query=1");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    // computeMetrics sorts perQuery by query_id (random UUIDs in the fixture),
    // so assert membership, not array order.
    expect(body.per_query).toHaveLength(2);
    expect(body.per_query).toEqual(
      expect.arrayContaining([
        {
          query_id: mainQ1Id,
          query_text: "iphone 15",
          ndcg: { "5": 0.9508013338940989 },
        },
        {
          query_id: mainQ2Id,
          query_text: "running shoes",
          ndcg: { "5": 0.7098097413968655 },
        },
      ]),
    );

    const truthy = await fetchMetrics(
      mainRoundId,
      pmCookie,
      "?k=5&per_query=true",
    );
    expect((await truthy.json<MetricsBody>()).per_query).toHaveLength(2);

    const off = await fetchMetrics(mainRoundId, pmCookie, "?k=5&per_query=0");
    expect(await off.json<MetricsBody>()).not.toHaveProperty("per_query");
  });

  it("rejects invalid params with 400", async () => {
    const bad = [
      "?k=0",
      "?k=-1",
      "?k=abc",
      "?k=5.5",
      "?k=",
      "?gain=foo",
      "?weight=count",
      "?relevance_threshold=-1",
      "?relevance_threshold=4", // must be < levels (4)
      "?relevance_threshold=1.5",
    ];
    for (const query of bad) {
      const res = await fetchMetrics(mainRoundId, pmCookie, query);
      expect(res.status, query).toBe(400);
      const body = await res.json<{ error: string; detail: unknown }>();
      expect(body.error, query).toBe("invalid_params");
      expect(body.detail, query).toBeDefined();
    }
  });

  it("derives the default threshold from the project grading levels", async () => {
    // levels=6 -> default threshold max(1, 6-2) = 4; grade 3 is below it.
    const res = await fetchMetrics(wideRoundId, pmCookie, "?k=5");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.relevance_threshold).toBe(4);
    expect(body.overall.ndcg["5"]).toBeCloseTo(1, 10);
    expect(body.overall.precision["5"]).toBeCloseTo(0, 10);
    expect(body.overall.mrr["5"]).toBeCloseTo(0, 10);
  });

  it("computes over finalized pairs only for a partial round", async () => {
    const res = await fetchMetrics(partialRoundId, pmCookie, "?k=5");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.status).toBe("rating");
    expect(body.graded_pairs).toBe(1);
    expect(body.total_pairs).toBe(3);
    expect(body.overall.ndcg["5"]).toBeCloseTo(1, 10);
    expect(body.coverage).toEqual({
      reused: 0,
      human_agreed: 1,
      human_llm: 0,
      llm: 0,
      arbitration: 0,
      resample_overturns: 0,
    });
    // q3 has no category/queryType: no buckets are created.
    expect(body.by_category).toEqual({});
    expect(body.by_query_type).toEqual({});
  });

  it("returns all-null overall and zero coverage for an empty round", async () => {
    const res = await fetchMetrics(emptyRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.round_id).toBe(emptyRoundId);
    expect(body.graded_pairs).toBe(0);
    expect(body.total_pairs).toBe(0);
    expect(body.overall).toEqual({
      ndcg: { "5": null, "10": null, "20": null },
      precision: { "5": null, "10": null, "20": null },
      mrr: { "5": null, "10": null, "20": null },
    });
    expect(body.by_category).toEqual({});
    expect(body.by_query_type).toEqual({});
    expect(body.coverage).toEqual({
      reused: 0,
      human_agreed: 0,
      human_llm: 0,
      llm: 0,
      arbitration: 0,
      resample_overturns: 0,
    });
  });

  it("splits coverage into five buckets by vote composition (M7)", async () => {
    const res = await fetchMetrics(llmMixRoundId, pmCookie, "?k=5");
    expect(res.status).toBe(200);
    const body = await res.json<MetricsBody>();
    expect(body.graded_pairs).toBe(5);
    expect(body.total_pairs).toBe(5);
    expect(body.coverage).toEqual({
      reused: 1,
      human_agreed: 1,
      human_llm: 1,
      llm: 1,
      arbitration: 1,
      resample_overturns: 0,
    });
    // Grades by rank [2, 3, 3, 2, 2] resolve regardless of vote source:
    // every pair is relevant at threshold 2 and rank 1 is relevant.
    expect(body.overall.precision["5"]).toBeCloseTo(1, 10);
    expect(body.overall.mrr["5"]).toBeCloseTo(1, 10);
  });
});

describe("GET /api/rounds/:a/compare/:b", () => {
  it("compares two rounds of the same project with union per-query deltas", async () => {
    const res = await fetchCompare(cmpRoundAId, cmpRoundBId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<CompareBody>();

    expect(Object.keys(body).sort()).toEqual(
      ["a", "b", "k", "shared_queries", "per_query"].sort(),
    );
    expect(body.k).toBe(10); // default
    expect(body.a).toEqual({
      round_id: cmpRoundAId,
      name: "cmp-a",
      overall_ndcg_at_k: expect.closeTo(0.6924414613095478, 10),
    });
    expect(body.b).toEqual({
      round_id: cmpRoundBId,
      name: "cmp-b",
      overall_ndcg_at_k: expect.closeTo(0.9758174784497388, 10),
    });
    expect(body.shared_queries).toBe(2);

    // Ordering: non-null deltas desc (gainers first, decliners last), then
    // null-delta rows by query_text asc.
    expect(body.per_query.map((q) => q.query_id)).toEqual([
      cmpQ1Id,
      cmpQ2Id,
      cmpQOnlyAId,
      cmpQOnlyBId,
    ]);
    expect(body.per_query[0]).toEqual({
      query_id: cmpQ1Id,
      query_text: "compare alpha",
      a: expect.closeTo(0.6309297535714574, 10),
      b: expect.closeTo(1, 10),
      delta: expect.closeTo(0.3690702464285426, 10),
    });
    expect(body.per_query[1]).toEqual({
      query_id: cmpQ2Id,
      query_text: "compare beta",
      a: expect.closeTo(1, 10),
      b: expect.closeTo(0.7098097413968655, 10),
      delta: expect.closeTo(-0.2901902586031345, 10),
    });
  });

  it("marks the absent side null instead of coercing to zero", async () => {
    const res = await fetchCompare(cmpRoundAId, cmpRoundBId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<CompareBody>();

    const onlyA = body.per_query.find((q) => q.query_id === cmpQOnlyAId);
    expect(onlyA).toEqual({
      query_id: cmpQOnlyAId,
      query_text: "compare only-a",
      a: expect.closeTo(1, 10),
      b: null,
      delta: null,
    });
    const onlyB = body.per_query.find((q) => q.query_id === cmpQOnlyBId);
    expect(onlyB).toEqual({
      query_id: cmpQOnlyBId,
      query_text: "compare only-b",
      a: null,
      b: expect.closeTo(1, 10),
      delta: null,
    });
    // Only the two queries graded in both rounds count as shared.
    expect(body.shared_queries).toBe(2);
  });

  it("honours k as a single value", async () => {
    const res = await fetchCompare(cmpRoundAId, cmpRoundBId, pmCookie, "?k=1");
    expect(res.status).toBe(200);
    const body = await res.json<CompareBody>();
    expect(body.k).toBe(1);
    const alpha = body.per_query.find((q) => q.query_id === cmpQ1Id);
    // k=1 truncates to the top pair: A [0] -> 0 (idcg 0), B [3] -> 1.
    expect(alpha?.a).toBeCloseTo(0, 10);
    expect(alpha?.b).toBeCloseTo(1, 10);
    expect(alpha?.delta).toBeCloseTo(1, 10);
  });

  it("rejects multi-valued or invalid k with 400", async () => {
    for (const query of ["?k=5,10", "?k=0", "?k=abc", "?k=2.5", "?k="]) {
      const res = await fetchCompare(cmpRoundAId, cmpRoundBId, pmCookie, query);
      expect(res.status, query).toBe(400);
      const body = await res.json<{ error: string }>();
      expect(body.error, query).toBe("invalid_params");
    }
  });

  it("rejects comparing a round with itself with 400 invalid_params", async () => {
    const res = await fetchCompare(cmpRoundAId, cmpRoundAId, pmCookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "invalid_params",
      detail: "cannot compare a round with itself",
    });
  });

  it("returns 404 for cross-project rounds, cross-tenant callers, or unknown ids", async () => {
    // mainRoundId lives in project metrics-main, cmpRoundAId in metrics-compare.
    const crossProject = await fetchCompare(mainRoundId, cmpRoundAId, pmCookie);
    expect(crossProject.status).toBe(404);
    expect(await crossProject.json()).toEqual({ error: "not_found" });
    const crossProjectRev = await fetchCompare(cmpRoundAId, mainRoundId, pmCookie);
    expect(crossProjectRev.status).toBe(404);

    const crossTenant = await fetchCompare(cmpRoundAId, cmpRoundBId, outsiderCookie);
    expect(crossTenant.status).toBe(404);

    const missing = await fetchCompare(cmpRoundAId, crypto.randomUUID(), pmCookie);
    expect(missing.status).toBe(404);
  });

  it("rejects raters and arbitrators with 403, anonymous with 401", async () => {
    for (const cookie of [raterCookie, arbitratorCookie]) {
      const res = await fetchCompare(cmpRoundAId, cmpRoundBId, cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
    }
    const anon = await fetchCompare(cmpRoundAId, cmpRoundBId);
    expect(anon.status).toBe(401);
  });

  it("allows tenant_admin", async () => {
    const res = await fetchCompare(cmpRoundAId, cmpRoundBId, adminCookie);
    expect(res.status).toBe(200);
  });
});

describe("GET /api/rounds/:id/queries/:queryId/judgments", () => {
  it("returns the full ranked list with product, judgments, and resample detail", async () => {
    const res = await fetchDrill(drillRoundId, drillQ1Id, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<DrillBody>();

    expect(body.query).toEqual({
      id: drillQ1Id,
      text: "drill alpha",
      category: "drill-cat",
      query_type: "navigational",
      frequency: 7,
    });

    // All five pairs of the round, rank ascending — unfinalized included.
    expect(body.pairs.map((p) => p.rank)).toEqual([1, 2, 3, 4, 5]);

    const [p1, p2, p3, p4, p5] = body.pairs;

    // rank1: human_agreed, resample judgment listed but never final.
    expect(p1?.pair_id).toBe(drillP1Id);
    expect(p1?.product).toEqual({
      product_id: "d-q1-p1",
      title: "Product d-q1-p1",
      category: "phones",
      image_url: "https://img.example.com/p1.png",
      price: "9.99",
      attrs: { color: "black", size: "M" },
    });
    expect(p1?.final_grade).toBe(2);
    expect(p1?.final_source).toBe("human_agreed");
    expect(p1?.judgments).toEqual([
      {
        source: "human",
        grade: 2,
        reason: null,
        judge_name: "rita@example.com",
        created_at: "2026-11-25T01:00:00.000Z",
      },
      {
        source: "human",
        grade: 2,
        reason: "matches intent",
        judge_name: "raj@example.com",
        created_at: "2026-11-25T02:00:00.000Z",
      },
      {
        source: "resample",
        grade: 0,
        reason: "stale title",
        judge_name: "raj@example.com",
        created_at: "2026-11-25T03:00:00.000Z",
      },
    ]);

    // rank2: arbitration wins over the human disagreement.
    expect(p2?.final_grade).toBe(1);
    expect(p2?.final_source).toBe("arbitration");
    expect(p2?.judgments.map((j) => j.judge_name)).toEqual([
      "rita@example.com",
      "raj@example.com",
      "arlene@example.com",
    ]);
    expect(p2?.judgments.map((j) => j.source)).toEqual([
      "human",
      "human",
      "arbitration",
    ]);
    expect(p2?.resample).toBeNull();

    // rank3: reused labels have no judge.
    expect(p3?.final_grade).toBe(3);
    expect(p3?.final_source).toBe("reused");
    expect(p3?.judgments).toEqual([
      {
        source: "reused",
        grade: 3,
        reason: null,
        judge_name: null,
        created_at: "2026-11-25T01:00:00.000Z",
      },
    ]);
    expect(p3?.product.attrs).toBeNull();

    // rank4: unfinalized pair — null final, judgments still visible.
    expect(p4?.pair_id).toBe(drillP4Id);
    expect(p4?.final_grade).toBeNull();
    expect(p4?.final_source).toBeNull();
    expect(p4?.judgments).toHaveLength(1);
    expect(p4?.resample).toBeNull();

    // rank5: pending pair — no judgments at all.
    expect(p5?.pair_id).toBe(drillP5Id);
    expect(p5?.final_grade).toBeNull();
    expect(p5?.final_source).toBeNull();
    expect(p5?.judgments).toEqual([]);
  });

  it("mounts the latest resample record of THIS round (overturned pair)", async () => {
    const res = await fetchDrill(drillRoundId, drillQ1Id, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<DrillBody>();
    const p1 = body.pairs.find((p) => p.pair_id === drillP1Id);
    // Latest round-matching record (T5) wins over the upheld one (T4); the
    // even newer T6 record belongs to drillOtherRound and must be ignored.
    expect(p1?.resample).toEqual({
      original_grade: 2,
      regrade: 0,
      overturned: true,
    });
  });

  it("stays traceable to the metrics endpoint (same grades, same pairs)", async () => {
    const metricsRes = await fetchMetrics(drillRoundId, pmCookie, "?k=5");
    expect(metricsRes.status).toBe(200);
    const metrics = await metricsRes.json<MetricsBody>();

    const drill1 = await (await fetchDrill(drillRoundId, drillQ1Id, pmCookie)).json<DrillBody>();
    const drill2 = await (await fetchDrill(drillRoundId, drillQ2Id, pmCookie)).json<DrillBody>();

    // Every pair the metrics endpoint counts appears in the drill-down with
    // a non-null final grade — no more, no fewer.
    const graded = [...drill1.pairs, ...drill2.pairs].filter(
      (p) => p.final_grade !== null,
    );
    expect(graded.length).toBe(metrics.graded_pairs);

    // Recomputing NDCG from the drill grades reproduces the endpoint value:
    // dq1 [2,1,3] weight 7, dq2 [3] weight 1 (exp gain, frequency weighting).
    const dcgOf = (grades: number[]) =>
      grades.reduce((sum, g, i) => sum + (2 ** g - 1) / Math.log2(i + 2), 0);
    const ndcgOf = (grades: number[]) => {
      const idcg = dcgOf([...grades].sort((a, b) => b - a));
      return idcg === 0 ? 0 : dcgOf(grades) / idcg;
    };
    const dq1Grades = drill1.pairs
      .filter((p) => p.final_grade !== null)
      .map((p) => p.final_grade as number);
    const dq2Grades = drill2.pairs
      .filter((p) => p.final_grade !== null)
      .map((p) => p.final_grade as number);
    expect(dq1Grades).toEqual([2, 1, 3]);
    expect(dq2Grades).toEqual([3]);
    const expected = (7 * ndcgOf(dq1Grades) + 1 * ndcgOf(dq2Grades)) / 8;
    expect(metrics.overall.ndcg["5"]).toBeCloseTo(expected, 10);
  });

  it("never mixes in pairs from another round of the same query", async () => {
    const res = await fetchDrill(drillRoundId, drillQ1Id, pmCookie);
    const body = await res.json<DrillBody>();
    expect(body.pairs.some((p) => p.pair_id === otherRoundPairId)).toBe(false);

    const other = await (await fetchDrill(drillOtherRoundId, drillQ1Id, pmCookie)).json<DrillBody>();
    expect(other.pairs.map((p) => p.pair_id)).toEqual([otherRoundPairId]);
    expect(other.pairs[0]?.final_grade).toBe(0);
    // The other round's resample record attaches there, not to drillRound.
    expect(other.pairs[0]?.resample).toBeNull();

    // A project query with no pairs in this round drills to an empty list.
    const empty = await (await fetchDrill(drillOtherRoundId, drillQ2Id, pmCookie)).json<DrillBody>();
    expect(empty.query.id).toBe(drillQ2Id);
    expect(empty.pairs).toEqual([]);
  });

  it("rejects raters and arbitrators with 403, anonymous with 401", async () => {
    for (const cookie of [raterCookie, arbitratorCookie]) {
      const res = await fetchDrill(drillRoundId, drillQ1Id, cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
    }
    const anon = await fetchDrill(drillRoundId, drillQ1Id);
    expect(anon.status).toBe(401);
  });

  it("allows tenant_admin", async () => {
    const res = await fetchDrill(drillRoundId, drillQ1Id, adminCookie);
    expect(res.status).toBe(200);
  });

  it("returns 404 for unknown ids, other projects' queries, and cross-tenant callers", async () => {
    const missingRound = await fetchDrill(crypto.randomUUID(), drillQ1Id, pmCookie);
    expect(missingRound.status).toBe(404);
    expect(await missingRound.json()).toEqual({ error: "not_found" });

    const missingQuery = await fetchDrill(drillRoundId, crypto.randomUUID(), pmCookie);
    expect(missingQuery.status).toBe(404);

    // cmpQ1Id lives in the metrics-compare project, not metrics-drill.
    const crossProject = await fetchDrill(drillRoundId, cmpQ1Id, pmCookie);
    expect(crossProject.status).toBe(404);

    const crossTenant = await fetchDrill(drillRoundId, drillQ1Id, outsiderCookie);
    expect(crossTenant.status).toBe(404);
  });

  it("chunks pair IN-lists past D1's bound-variable cap (105 pairs, one query)", async () => {
    const res = await fetchDrill(drillBigRoundId, drillBigQId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<DrillBody>();

    // Every pair returned, rank ascending — nothing lost at the chunk seam.
    expect(body.pairs).toHaveLength(105);
    expect(body.pairs.map((p) => p.rank)).toEqual(
      Array.from({ length: 105 }, (_, i) => i + 1),
    );
    expect(
      body.pairs.every(
        (p) => p.final_grade === 2 && p.final_source === "human_agreed",
      ),
    ).toBe(true);
    expect(body.pairs.every((p) => p.judgments.length >= 1)).toBe(true);

    // A second-chunk pair keeps its judgments (ascending) and resample mount.
    const last = body.pairs[104];
    expect(last?.pair_id).toBe(drillBigLastPairId);
    expect(last?.judgments.map((j) => j.judge_name)).toEqual([
      "rita@example.com",
      "raj@example.com",
    ]);
    expect(last?.resample).toEqual({
      original_grade: 1,
      regrade: 2,
      overturned: true,
    });

    // No other pair has a resample record.
    expect(body.pairs.slice(0, 104).every((p) => p.resample === null)).toBe(true);
  });
});
