import { and, asc, eq } from "drizzle-orm";
import type { Database, DrizzleDb } from "../db/client";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldenTasks,
  goldLabels,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmCascadeRoutings,
  llmConfigs,
  llmJobs,
  pairs,
  productSnapshots,
  querySetMembers,
} from "@queryjudge/core/db/schema";
import { persistQueryResults, type PersistItem } from "../judging/persist-pairs";
import { productFingerprint } from "../judging/fingerprint";
import { weightedCohensKappa } from "../judging/kappa";
import { detectReuse } from "../judging/reuse";
import { computeEce, CONFIDENCE_GATE_MAX_ECE } from "../llm/calibration-metrics";
import { DEFAULT_PROMPT_TEMPLATE } from "../llm/prompt";
import {
  DEMO_ARBITRATOR_ID,
  DEMO_LLM_CONFIG_ID,
  DEMO_LLM_CONFIG_PRO_ID,
  DEMO_PROJECT_ID,
  DEMO_QUERY_SET_BENCHMARK_ID,
  DEMO_RATER_IDS,
  DEMO_RATER_USER_ID,
  DEMO_ROUND_1_ID,
  DEMO_ROUND_2_ID,
  DEMO_ROUND_3_ID,
  DEMO_ROUND_4_ID,
  DEMO_ROUND_5_ID,
} from "./constants";
import {
  DEMO_CASCADE_PRODUCTS,
  DEMO_PRODUCTS,
  DEMO_QUERIES,
  type DemoProduct,
} from "./fixtures";
import { batchInChunks, type StatementBuilder } from "./seed-base";

/** Mirrors the project default (projects.fingerprint_fields). */
const FINGERPRINT_FIELDS = ["title", "category", "image_url", "price"];
const LLM_MODEL = "demo-judge-mini";

const PRODUCTS_BY_CATEGORY = new Map<string, DemoProduct[]>();
for (const p of DEMO_PRODUCTS) {
  const list = PRODUCTS_BY_CATEGORY.get(p.category) ?? [];
  list.push(p);
  PRODUCTS_BY_CATEGORY.set(p.category, list);
}

const CASCADE_PRODUCTS_BY_CATEGORY = new Map<string, DemoProduct[]>();
for (const p of DEMO_CASCADE_PRODUCTS) {
  const list = CASCADE_PRODUCTS_BY_CATEGORY.get(p.category) ?? [];
  list.push(p);
  CASCADE_PRODUCTS_BY_CATEGORY.set(p.category, list);
}

const QUERY_TEXT = new Map(DEMO_QUERIES.map((q, i) => [`demo-q-${i + 1}`, q.text]));
const QUERY_CATEGORY = new Map(
  DEMO_QUERIES.map((q, i) => [`demo-q-${i + 1}`, q.category]),
);

function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 86_400_000);
}

/** Deterministic 32-bit string hash — seed data must be stable across runs. */
function hashInt(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/** Weighted relevance: mostly 2/3, some 0/1 — a realistic grade mix. */
function baseGrade(queryText: string, productId: string): number {
  const r = hashInt(`${queryText}|${productId}`) % 100;
  if (r < 10) return 0;
  if (r < 25) return 1;
  if (r < 60) return 2;
  return 3;
}

function differ(grade: number): number {
  return grade >= 2 ? grade - 1 : grade + 1;
}

function reasonFor(grade: number): string | null {
  if (grade === 0) return "与查询意图完全无关";
  if (grade === 1) return "边缘相关：类目相近但关键属性不符";
  return null;
}

const LLM_REASONS = [
  "标题核心词与查询意图匹配",
  "类目与属性均符合查询要求",
  "商品与查询部分匹配，属性有偏差",
] as const;

function queryGlobalIndex(queryId: string): number {
  return Number(queryId.replace("demo-q-", "")) - 1;
}

/**
 * Product picks for a query, drawn from its category pool by deterministic
 * offsets. Round 1 uses even offsets; round 2 reuses the first three and
 * adds odd-offset fresh ones; round 3 uses the remaining odd offsets — so
 * no (query, product) pair in round 3 carries an active label (its reuse
 * detection is a faithful no-op), and round 2's overlap is fingerprint
 * identical (same fixture objects → automatic reuse).
 */
function toPersistItem(p: DemoProduct, rank: number): PersistItem {
  return {
    product_id: p.productId,
    title: p.title,
    category: p.category,
    image_url: null,
    price: p.price,
    attrs: p.attrs,
    rank,
  };
}

function itemsFor(queryId: string, offsets: number[]): PersistItem[] {
  const global = queryGlobalIndex(queryId);
  const category = DEMO_QUERIES[global].category;
  const pool = PRODUCTS_BY_CATEGORY.get(category)!;
  const k = DEMO_QUERIES.slice(0, global).filter((q) => q.category === category).length;
  return offsets.map((o, j) => toPersistItem(pool[(k * 3 + o) % pool.length], j + 1));
}

/** Three fresh products per benchmark query for the cascade rounds. The
 * baseline variant reuses the two never-picked offsets (5, 10) plus the
 * baseline-only fixture; the regression variant uses the three
 * regression-only fixtures, so the two rounds can never share a
 * (query, product) pair with each other or with rounds 1–3. */
function cascadeItemsFor(
  queryId: string,
  variant: "baseline" | "regression",
): PersistItem[] {
  const global = queryGlobalIndex(queryId);
  const category = DEMO_QUERIES[global].category;
  const pool = PRODUCTS_BY_CATEGORY.get(category)!;
  const cascadePool = CASCADE_PRODUCTS_BY_CATEGORY.get(category)!;
  const k = DEMO_QUERIES.slice(0, global).filter((q) => q.category === category).length;
  const products =
    variant === "baseline"
      ? [
          pool[(k * 3 + 5) % pool.length],
          pool[(k * 3 + 10) % pool.length],
          cascadePool[0],
        ]
      : cascadePool.slice(1, 4);
  return products.map((p, j) => toPersistItem(p, j + 1));
}

async function insertRound(
  db: Database,
  id: string,
  name: string,
  config: unknown,
  createdAt: Date,
): Promise<void> {
  await db.insert(evalRounds).values({
    id,
    projectId: DEMO_PROJECT_ID,
    name,
    status: "draft",
    config: JSON.stringify(config),
    createdAt,
  });
}

/**
 * Accumulated writes for one round's judging. Everything is computed
 * in memory and flushed in chunked batches: on the free plan a Worker
 * invocation cannot afford per-pair domain-function round-trips (~10 D1
 * calls × 300 pairs). The write shapes replicate the domain functions
 * exactly — finalizePair's v1 label insert (same fingerprint the snapshot
 * already carries, computed by the same productFingerprint), the
 * arbitration route's ruling + judgment pair, resolvePairVotes' status
 * outcomes — and the demo-seed tests pin those invariants.
 */
interface RoundWrites {
  assignments: (typeof assignments.$inferInsert)[];
  judgments: (typeof judgments.$inferInsert)[];
  arbitrations: (typeof arbitrations.$inferInsert)[];
  labels: (typeof goldLabels.$inferInsert)[];
  routings: (typeof llmCascadeRoutings.$inferInsert)[];
  jobs: (typeof llmJobs.$inferInsert)[];
  finalizedPairIds: string[];
  ratingPairIds: string[];
  arbitrationPairIds: string[];
}

function emptyWrites(): RoundWrites {
  return {
    assignments: [],
    judgments: [],
    arbitrations: [],
    labels: [],
    routings: [],
    jobs: [],
    finalizedPairIds: [],
    ratingPairIds: [],
    arbitrationPairIds: [],
  };
}

async function flushRoundWrites(db: Database, w: RoundWrites): Promise<void> {
  await batchInChunks(db, () => [
    ...w.assignments.map((r) => (tx: DrizzleDb) => tx.insert(assignments).values(r)),
    ...w.judgments.map((r) => (tx: DrizzleDb) => tx.insert(judgments).values(r)),
    ...w.arbitrations.map((r) => (tx: DrizzleDb) => tx.insert(arbitrations).values(r)),
    ...w.labels.map((r) => (tx: DrizzleDb) => tx.insert(goldLabels).values(r)),
    ...w.routings.map((r) => (tx: DrizzleDb) => tx.insert(llmCascadeRoutings).values(r)),
    ...w.jobs.map((r) => (tx: DrizzleDb) => tx.insert(llmJobs).values(r)),
    ...w.finalizedPairIds.map((id) => (tx: DrizzleDb) =>
      tx.update(pairs).set({ status: "finalized" }).where(eq(pairs.id, id)),
    ),
    ...w.ratingPairIds.map((id) => (tx: DrizzleDb) =>
      tx.update(pairs).set({ status: "rating" }).where(eq(pairs.id, id)),
    ),
    ...w.arbitrationPairIds.map((id) => (tx: DrizzleDb) =>
      tx.update(pairs).set({ status: "arbitration" }).where(eq(pairs.id, id)),
    ),
  ]);
}

type SeedPair = typeof pairs.$inferSelect;

/** Snapshot fingerprints for a round, keyed by snapshot id. */
async function snapshotFingerprints(db: Database, roundId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: productSnapshots.id, fingerprint: productSnapshots.fingerprint })
    .from(productSnapshots)
    .where(eq(productSnapshots.roundId, roundId));
  return new Map(rows.map((r) => [r.id, r.fingerprint]));
}

/** Accumulates the arbitration write set for one disagreeing pair,
 * mirroring routes/arbitration.ts. */
function accumulateArbitration(
  w: RoundWrites,
  pair: SeedPair,
  fingerprint: string,
  overruledAssignmentIds: string[],
  gradeA: number,
  gradeB: number,
  id: string,
): void {
  const grade = hashInt(`arb|${pair.queryId}|${pair.productId}`) % 2 === 0 ? gradeA : gradeB;
  const reason = "复核商品详情与查询意图后裁定";
  w.arbitrations.push({
    id,
    pairId: pair.id,
    arbitratorId: DEMO_ARBITRATOR_ID,
    grade,
    reason,
    overruledAssignmentIds: JSON.stringify(overruledAssignmentIds),
  });
  w.judgments.push({
    id: `${id}-j`,
    pairId: pair.id,
    assignmentId: null,
    source: "arbitration",
    grade,
    reason,
    judgeId: DEMO_ARBITRATOR_ID,
  });
  w.labels.push({
    id: `${id}-label`,
    projectId: DEMO_PROJECT_ID,
    queryId: pair.queryId,
    productId: pair.productId,
    grade,
    fingerprint,
    version: 1,
    source: "arbitration",
    active: 1,
  });
  w.finalizedPairIds.push(pair.id);
}

/** Accumulates one agreed pair's v1 gold label (finalizePair's write for a
 * first-time finalization) plus the status flip. */
function accumulateAgreement(
  w: RoundWrites,
  pair: SeedPair,
  fingerprint: string,
  grade: number,
  source: "human" | "human_llm",
  id: string,
): void {
  w.labels.push({
    id,
    projectId: DEMO_PROJECT_ID,
    queryId: pair.queryId,
    productId: pair.productId,
    grade,
    fingerprint,
    version: 1,
    source,
    active: 1,
  });
  w.finalizedPairIds.push(pair.id);
}

/** Two blind human votes on every pair of the round, accumulated in bulk.
 * When `reattributeFirstVoteTo` is set, every third pair's first vote is
 * attributed to that user instead of the rotating fake rater — used to give
 * the loginable demo rater a believable round-1 history without changing
 * vote counts, finalization, or labels. */
async function judgePairsHuman(
  db: Database,
  roundId: string,
  idPrefix: string,
  reattributeFirstVoteTo?: string,
): Promise<void> {
  const roundPairs = await db
    .select()
    .from(pairs)
    .where(eq(pairs.roundId, roundId))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, roundId);

  const w = emptyWrites();
  for (let p = 0; p < roundPairs.length; p++) {
    const pair = roundPairs[p];
    const queryText = QUERY_TEXT.get(pair.queryId)!;
    const fingerprint = fingerprints.get(pair.snapshotId)!;
    const raterA =
      reattributeFirstVoteTo !== undefined && p % 3 === 0
        ? reattributeFirstVoteTo
        : DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const raterB = DEMO_RATER_IDS[(p + 1) % DEMO_RATER_IDS.length];
    const gradeA = baseGrade(queryText, pair.productId);
    const agree = hashInt(`agree|${pair.queryId}|${pair.productId}`) % 100 < 85;
    const gradeB = agree ? gradeA : differ(gradeA);
    const a1 = `${idPrefix}-a-${p}-1`;
    const a2 = `${idPrefix}-a-${p}-2`;

    w.assignments.push(
      {
        id: a1,
        pairId: pair.id,
        userId: raterA,
        kind: "initial",
        seq: 1,
        status: "submitted",
        submittedAt: new Date(),
      },
      {
        id: a2,
        pairId: pair.id,
        userId: raterB,
        kind: "initial",
        seq: 2,
        status: "submitted",
        submittedAt: new Date(),
      },
    );
    w.judgments.push(
      {
        id: `${idPrefix}-j-${p}-1`,
        pairId: pair.id,
        assignmentId: a1,
        source: "human",
        grade: gradeA,
        reason: reasonFor(gradeA),
        judgeId: raterA,
      },
      {
        id: `${idPrefix}-j-${p}-2`,
        pairId: pair.id,
        assignmentId: a2,
        source: "human",
        grade: gradeB,
        reason: reasonFor(gradeB),
        judgeId: raterB,
      },
    );

    if (agree) {
      accumulateAgreement(w, pair, fingerprint, gradeA, "human", `${idPrefix}-label-${p}`);
    } else {
      accumulateArbitration(w, pair, fingerprint, [a1, a2], gradeA, gradeB, `${idPrefix}-arb-${p}`);
    }
  }
  await flushRoundWrites(db, w);
}

async function seedRound1(db: Database): Promise<void> {
  await insertRound(
    db,
    DEMO_ROUND_1_ID,
    "第 1 轮 · 基线双评",
    { judging: { mode: "human", llm_config_ids: [] } },
    daysAgo(14),
  );
  for (let i = 0; i < DEMO_QUERIES.length; i++) {
    await persistQueryResults(
      db,
      { id: DEMO_ROUND_1_ID, projectId: DEMO_PROJECT_ID },
      { id: `demo-q-${i + 1}` },
      itemsFor(`demo-q-${i + 1}`, R1_OFFSETS),
      FINGERPRINT_FIELDS,
      2,
    );
  }
  await judgePairsHuman(db, DEMO_ROUND_1_ID, "demo-r1", DEMO_RATER_USER_ID);
  await db
    .update(evalRounds)
    .set({ status: "done" })
    .where(eq(evalRounds.id, DEMO_ROUND_1_ID));
}

/** Golden bank drawn from round-1 finalized labels (the "从完结比对对收录"
 * path), plus the two demo LLM configs and their finished calibration runs. */
async function seedGoldenAndLlm(db: Database): Promise<void> {
  const labels = await db
    .select()
    .from(goldLabels)
    .where(eq(goldLabels.projectId, DEMO_PROJECT_ID))
    .orderBy(asc(goldLabels.queryId), asc(goldLabels.productId));
  const step = Math.max(1, Math.floor(labels.length / 20));
  const picked = labels.filter((_, i) => i % step === 0).slice(0, 20);

  await batchInChunks(db, () => {
    const statements: StatementBuilder[] = picked.map((label, i) => (tx: DrizzleDb) =>
      tx.insert(goldenTasks).values({
        id: `demo-gt-${i + 1}`,
        projectId: DEMO_PROJECT_ID,
        queryId: label.queryId,
        productId: label.productId,
        grade: label.grade,
        rationale:
          label.grade >= 2
            ? "黄金标准：商品与查询高度相关，可作为评分基准"
            : "黄金标准：商品与查询不相关，用于识别宽松判分",
      }),
    );

    const calibrationPlans = [
      {
        config: {
          id: DEMO_LLM_CONFIG_ID,
          name: "演示评分员 mini",
          model: LLM_MODEL,
          endpoint: "https://demo.invalid/v1",
        },
        runId: "demo-cal-run-1",
        itemPrefix: "demo-cal-item-mini",
        createdAt: daysAgo(6),
        isCorrect: (i: number) => i % 5 !== 0,
        confidence: (i: number, correct: boolean) =>
          correct ? 0.88 + (i % 5) * 0.01 : 0.2 + (i % 3) * 0.03,
      },
      {
        config: {
          id: DEMO_LLM_CONFIG_PRO_ID,
          name: "演示评分员 pro",
          model: "demo-judge-pro",
          endpoint: "https://demo-pro.invalid/v1",
        },
        runId: "demo-cal-run-2",
        itemPrefix: "demo-cal-item-pro",
        createdAt: daysAgo(5),
        isCorrect: (i: number) => i !== 7,
        confidence: (i: number, correct: boolean) =>
          correct ? 0.94 + (i % 5) * 0.01 : 0.4,
      },
    ] as const;

    for (const plan of calibrationPlans) {
      const items = picked.map((label, i) => {
        const expected = label.grade;
        const correct = plan.isCorrect(i);
        return {
          id: `${plan.itemPrefix}-${i + 1}`,
          runId: plan.runId,
          goldenTaskId: `demo-gt-${i + 1}`,
          status: "done" as const,
          attempts: 1,
          expectedGrade: expected,
          llmGrade: correct ? expected : differ(expected),
          correct: correct ? 1 : 0,
          reason:
            LLM_REASONS[
              hashInt(`cal-r|${plan.runId}|${i}`) % LLM_REASONS.length
            ],
          confidence: plan.confidence(i, correct),
        };
      });
      const kappa = weightedCohensKappa(
        items.map((item) => [item.expectedGrade, item.llmGrade]),
        3,
      );
      const ece = computeEce(items);
      const confidenceGate =
        ece === null ? null : ece <= CONFIDENCE_GATE_MAX_ECE ? 1 : 0;

      statements.push(
        (tx: DrizzleDb) =>
          tx.insert(llmConfigs).values({
            id: plan.config.id,
            projectId: DEMO_PROJECT_ID,
            name: plan.config.name,
            provider: "openai_compatible",
            endpoint: plan.config.endpoint,
            model: plan.config.model,
            apiKey: null,
            enabled: 1,
            promptTemplate: DEFAULT_PROMPT_TEMPLATE,
            promptVersion: 1,
            createdAt: daysAgo(7),
            updatedAt: daysAgo(7),
          }),
        (tx: DrizzleDb) =>
          tx.insert(llmCalibrationRuns).values({
            id: plan.runId,
            projectId: DEMO_PROJECT_ID,
            llmConfigId: plan.config.id,
            status: "done",
            promptVersion: 1,
            model: plan.config.model,
            promptTemplate: DEFAULT_PROMPT_TEMPLATE,
            kappa,
            ece,
            confidenceGate,
            createdAt: plan.createdAt,
          }),
        ...items.map((item) => (tx: DrizzleDb) =>
          tx.insert(llmCalibrationItems).values(item),
        ),
      );
    }
    return statements;
  });
}

async function seedRound2(db: Database): Promise<void> {
  await insertRound(
    db,
    DEMO_ROUND_2_ID,
    "第 2 轮 · 人机协同",
    { judging: { mode: "human_llm", llm_config_ids: [DEMO_LLM_CONFIG_ID] } },
    daysAgo(7),
  );
  for (let i = 0; i < DEMO_QUERIES.length; i++) {
    await persistQueryResults(
      db,
      { id: DEMO_ROUND_2_ID, projectId: DEMO_PROJECT_ID },
      { id: `demo-q-${i + 1}` },
      itemsFor(`demo-q-${i + 1}`, R2_OFFSETS),
      FINGERPRINT_FIELDS,
      1,
    );
  }
  // Overlapping products carry identical fields → fingerprints match the
  // round-1 labels → automatic reuse (source='reused', no new versions).
  await detectReuse(db, DEMO_ROUND_2_ID);

  const freshPairs = await db
    .select()
    .from(pairs)
    .where(and(eq(pairs.roundId, DEMO_ROUND_2_ID), eq(pairs.status, "pending")))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, DEMO_ROUND_2_ID);

  const w = emptyWrites();
  for (let p = 0; p < freshPairs.length; p++) {
    const pair = freshPairs[p];
    const queryText = QUERY_TEXT.get(pair.queryId)!;
    const fingerprint = fingerprints.get(pair.snapshotId)!;
    const llmGrade = baseGrade(queryText, pair.productId);
    const humanAgrees = hashInt(`hl|${pair.queryId}|${pair.productId}`) % 100 < 80;
    const humanGrade = humanAgrees ? llmGrade : differ(llmGrade);
    const rater = DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const a1 = `demo-r2-a-${p}-1`;

    w.judgments.push({
      id: `demo-r2-j-llm-${p}`,
      pairId: pair.id,
      assignmentId: null,
      source: "llm",
      grade: llmGrade,
      reason: LLM_REASONS[hashInt(`llm-r|${p}`) % LLM_REASONS.length],
      judgeId: null,
      llmConfigId: DEMO_LLM_CONFIG_ID,
    });
    w.assignments.push({
      id: a1,
      pairId: pair.id,
      userId: rater,
      kind: "initial",
      seq: 1,
      status: "submitted",
      submittedAt: new Date(),
    });
    w.judgments.push({
      id: `demo-r2-j-human-${p}`,
      pairId: pair.id,
      assignmentId: a1,
      source: "human",
      grade: humanGrade,
      reason: reasonFor(humanGrade),
      judgeId: rater,
    });

    if (humanAgrees) {
      accumulateAgreement(w, pair, fingerprint, llmGrade, "human_llm", `demo-r2-label-${p}`);
    } else {
      accumulateArbitration(w, pair, fingerprint, [a1], llmGrade, humanGrade, `demo-r2-arb-${p}`);
    }
  }
  await flushRoundWrites(db, w);

  // llm_jobs rows for the fresh pairs (the LLM "voted" on exactly these).
  await batchInChunks(db, () =>
    freshPairs.map((pair, p) => (tx: DrizzleDb) =>
      tx.insert(llmJobs).values({
        id: `demo-r2-llmjob-${p}`,
        roundId: DEMO_ROUND_2_ID,
        pairId: pair.id,
        llmConfigId: DEMO_LLM_CONFIG_ID,
        status: "success",
        attempts: 1,
        promptVersion: 1,
        model: LLM_MODEL,
        promptTemplate: DEFAULT_PROMPT_TEMPLATE,
      }),
    ),
  );

  await db
    .update(evalRounds)
    .set({ status: "done" })
    .where(eq(evalRounds.id, DEMO_ROUND_2_ID));
}

async function seedRound3(db: Database): Promise<void> {
  await insertRound(
    db,
    DEMO_ROUND_3_ID,
    "第 3 轮 · 进行中",
    { judging: { mode: "human", llm_config_ids: [] } },
    daysAgo(1),
  );
  for (let i = 0; i < DEMO_QUERIES.length; i++) {
    await persistQueryResults(
      db,
      { id: DEMO_ROUND_3_ID, projectId: DEMO_PROJECT_ID },
      { id: `demo-q-${i + 1}` },
      itemsFor(`demo-q-${i + 1}`, R3_OFFSETS),
      FINGERPRINT_FIELDS,
      2,
    );
  }
  // Fresh products only — reuse detection is a faithful no-op here.
  await detectReuse(db, DEMO_ROUND_3_ID);

  const roundPairs = await db
    .select()
    .from(pairs)
    .where(eq(pairs.roundId, DEMO_ROUND_3_ID))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, DEMO_ROUND_3_ID);

  const w = emptyWrites();
  for (let p = 0; p < roundPairs.length; p++) {
    const pair = roundPairs[p];
    const bucket = p % 3;
    if (bucket === 2) {
      continue; // untouched pending — claimable by the demo visitor
    }
    const queryText = QUERY_TEXT.get(pair.queryId)!;
    if (p % 6 === 4) {
      // Arbitration-pending: two disagreeing votes waiting for the demo
      // admin, so the arbitration desk has real cases to rule on.
      const raterA = DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
      const raterB = DEMO_RATER_IDS[(p + 1) % DEMO_RATER_IDS.length];
      const gradeA = baseGrade(queryText, pair.productId);
      const gradeB = differ(gradeA);
      const a1 = `demo-r3-a-${p}-1`;
      const a2 = `demo-r3-a-${p}-2`;
      w.assignments.push(
        {
          id: a1,
          pairId: pair.id,
          userId: raterA,
          kind: "initial",
          seq: 1,
          status: "submitted",
          submittedAt: new Date(),
        },
        {
          id: a2,
          pairId: pair.id,
          userId: raterB,
          kind: "initial",
          seq: 2,
          status: "submitted",
          submittedAt: new Date(),
        },
      );
      w.judgments.push(
        {
          id: `demo-r3-j-${p}-1`,
          pairId: pair.id,
          assignmentId: a1,
          source: "human",
          grade: gradeA,
          reason: reasonFor(gradeA),
          judgeId: raterA,
        },
        {
          id: `demo-r3-j-${p}-2`,
          pairId: pair.id,
          assignmentId: a2,
          source: "human",
          grade: gradeB,
          reason: reasonFor(gradeB),
          judgeId: raterB,
        },
      );
      w.arbitrationPairIds.push(pair.id);
      continue;
    }
    const raterA = DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const gradeA = baseGrade(queryText, pair.productId);
    const a1 = `demo-r3-a-${p}-1`;

    w.assignments.push({
      id: a1,
      pairId: pair.id,
      userId: raterA,
      kind: "initial",
      seq: 1,
      status: "submitted",
      submittedAt: new Date(),
    });
    w.judgments.push({
      id: `demo-r3-j-${p}-1`,
      pairId: pair.id,
      assignmentId: a1,
      source: "human",
      grade: gradeA,
      reason: reasonFor(gradeA),
      judgeId: raterA,
    });

    if (bucket === 0) {
      // Fully double-judged and agreed → finalized.
      const raterB = DEMO_RATER_IDS[(p + 1) % DEMO_RATER_IDS.length];
      const a2 = `demo-r3-a-${p}-2`;
      w.assignments.push({
        id: a2,
        pairId: pair.id,
        userId: raterB,
        kind: "initial",
        seq: 2,
        status: "submitted",
        submittedAt: new Date(),
      });
      w.judgments.push({
        id: `demo-r3-j-${p}-2`,
        pairId: pair.id,
        assignmentId: a2,
        source: "human",
        grade: gradeA,
        reason: reasonFor(gradeA),
        judgeId: raterB,
      });
      accumulateAgreement(
        w,
        pair,
        fingerprints.get(pair.snapshotId)!,
        gradeA,
        "human",
        `demo-r3-label-${p}`,
      );
    } else {
      // One vote in, waiting for the second rater.
      w.ratingPairIds.push(pair.id);
    }
  }
  await flushRoundWrites(db, w);
  await seedInvalidations(db);

  await db
    .update(evalRounds)
    .set({ status: "rating" })
    .where(eq(evalRounds.id, DEMO_ROUND_3_ID));
}

/**
 * Seeds the invalidation review queue: two products that carry an active
 * gold label from rounds 1–2 resurface in round 3 with altered attributes
 * (price bump → new fingerprint), staged against their previous label so
 * the queue can render a per-field diff. Deterministic (first two labeled
 * products) and idempotent via the fixed ids.
 */
async function seedInvalidations(db: Database): Promise<void> {
  const labels = await db
    .select()
    .from(goldLabels)
    .where(and(eq(goldLabels.projectId, DEMO_PROJECT_ID), eq(goldLabels.active, 1)))
    .orderBy(asc(goldLabels.queryId), asc(goldLabels.productId));

  // Only products absent from round 3 qualify: the invalidated pair needs a
  // fresh "current" snapshot, and (round_id, product_id) is unique.
  const picked: typeof labels = [];
  for (const label of labels) {
    if (picked.length >= 2) break;
    if (label.fingerprint === null) continue;
    const inRound3 = await db
      .select({ id: productSnapshots.id })
      .from(productSnapshots)
      .where(
        and(
          eq(productSnapshots.roundId, DEMO_ROUND_3_ID),
          eq(productSnapshots.productId, label.productId),
        ),
      )
      .limit(1);
    if (inRound3.length === 0) {
      picked.push(label);
    }
  }

  for (let i = 0; i < picked.length; i++) {
    const label = picked[i];
    const prevSnaps = await db
      .select()
      .from(productSnapshots)
      .where(
        and(
          eq(productSnapshots.productId, label.productId),
          eq(productSnapshots.fingerprint, label.fingerprint!),
        ),
      )
      .limit(1);
    const base = prevSnaps[0];
    if (!base) continue;

    const alteredPrice = String(Number(base.price ?? "0") + 20);
    const fingerprint = await productFingerprint(FINGERPRINT_FIELDS, {
      title: base.title,
      category: base.category ?? "",
      image_url: base.imageUrl ?? "",
      price: alteredPrice,
      attrs: base.attrs ? JSON.parse(base.attrs) : undefined,
      product_id: label.productId,
    });
    const snapshotId = `demo-r3-inv-snap-${i}`;
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId: DEMO_PROJECT_ID,
      roundId: DEMO_ROUND_3_ID,
      productId: label.productId,
      title: base.title,
      category: base.category,
      imageUrl: base.imageUrl,
      price: alteredPrice,
      attrs: base.attrs,
      fingerprint,
    });
    await db.insert(pairs).values({
      id: `demo-r3-inv-${i}`,
      roundId: DEMO_ROUND_3_ID,
      queryId: label.queryId,
      productId: label.productId,
      snapshotId,
      rank: 90 + i,
      status: "invalidated",
      prevGrade: label.grade,
      prevFingerprint: label.fingerprint,
      skipReuseDetection: 1,
    });
  }
}

interface CascadeRoundSpec {
  id: string;
  name: string;
  createdAt: Date;
  finalStatus: "done" | "arbitrating";
  variant: "baseline" | "regression";
  resolvedDisagreements: number;
}

/**
 * One cascade round: three fresh products per benchmark query, one primary
 * LLM vote per pair, a secondary vote for every escalated pair, and a
 * routing row that makes single-vote finalizations auditable. The smallest
 * category in the benchmark set is marked as the high-risk slice and ALL of
 * its pairs escalate (matching production's 100% slice rule); two more
 * pairs escalate on low confidence and disagree, and one escalates on the
 * audit stream. `resolvedDisagreements` of the confidence disagreements are
 * finalized through arbitration (the rest stay pending).
 */
async function seedCascadeRound(
  db: Database,
  spec: CascadeRoundSpec,
): Promise<void> {
  await db.insert(evalRounds).values({
    id: spec.id,
    projectId: DEMO_PROJECT_ID,
    name: spec.name,
    status: "draft",
    config: "{}",
    querySetId: DEMO_QUERY_SET_BENCHMARK_ID,
    createdAt: spec.createdAt,
  });

  const members = await db
    .select({ queryId: querySetMembers.queryId })
    .from(querySetMembers)
    .where(eq(querySetMembers.querySetId, DEMO_QUERY_SET_BENCHMARK_ID))
    .orderBy(asc(querySetMembers.queryId));
  for (const member of members) {
    await persistQueryResults(
      db,
      { id: spec.id, projectId: DEMO_PROJECT_ID },
      { id: member.queryId },
      cascadeItemsFor(member.queryId, spec.variant),
      FINGERPRINT_FIELDS,
      0,
    );
  }
  await detectReuse(db, spec.id);

  const roundPairs = await db
    .select()
    .from(pairs)
    .where(eq(pairs.roundId, spec.id))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, spec.id);

  // Pick the smallest category in the benchmark set as the explicit
  // high-risk slice. Production escalates every pair in a sliced category,
  // so the seed must do the same to keep the visible config and the stored
  // routing rows interchangeable.
  const categoryCounts = new Map<string, number>();
  for (const pair of roundPairs) {
    const category = QUERY_CATEGORY.get(pair.queryId)!;
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  }
  const sliceCategory = [...categoryCounts.entries()].sort(
    ([a, countA], [b, countB]) =>
      countA - countB || (a < b ? -1 : a > b ? 1 : 0),
  )[0][0];

  const plans: Array<{
    pair: SeedPair;
    p: number;
    trigger: "audit" | "confidence" | "slice";
    disagree: boolean;
    resolved: boolean;
  }> = [];
  const otherPairs: Array<{ pair: SeedPair; p: number }> = [];
  for (let p = 0; p < roundPairs.length; p++) {
    const pair = roundPairs[p];
    if (QUERY_CATEGORY.get(pair.queryId) === sliceCategory) {
      plans.push({ pair, p, trigger: "slice", disagree: false, resolved: false });
    } else {
      otherPairs.push({ pair, p });
    }
  }
  otherPairs.slice(0, 2).forEach(({ pair, p }, index) => {
    plans.push({
      pair,
      p,
      trigger: "confidence",
      disagree: true,
      resolved: index < spec.resolvedDisagreements,
    });
  });
  const auditPair = otherPairs[2];
  plans.push({
    pair: auditPair.pair,
    p: auditPair.p,
    trigger: "audit",
    disagree: false,
    resolved: false,
  });

  const planByPairId = new Map(plans.map((plan) => [plan.pair.id, plan]));
  const sliceCategories = [sliceCategory];

  const w = emptyWrites();
  for (let p = 0; p < roundPairs.length; p++) {
    const pair = roundPairs[p];
    const queryText = QUERY_TEXT.get(pair.queryId)!;
    const fingerprint = fingerprints.get(pair.snapshotId)!;
    const plan = planByPairId.get(pair.id);
    const primaryGrade = baseGrade(queryText, pair.productId);
    const primaryConfidence =
      plan?.trigger === "confidence"
        ? 0.55 + (p % 10) / 100
        : 0.88 + (p % 10) / 100;
    const secondaryGrade = plan?.disagree ? differ(primaryGrade) : primaryGrade;
    const secondaryConfidence = 0.9 + (p % 5) / 100;
    const secondaryJobId = `${spec.id}-job2-${p}`;

    w.jobs.push({
      id: `${spec.id}-job-${p}`,
      roundId: spec.id,
      pairId: pair.id,
      llmConfigId: DEMO_LLM_CONFIG_ID,
      status: "success",
      attempts: 1,
      promptVersion: 1,
      model: LLM_MODEL,
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    w.judgments.push({
      id: `${spec.id}-j-${p}-1`,
      pairId: pair.id,
      assignmentId: null,
      source: "llm",
      grade: primaryGrade,
      reason:
        LLM_REASONS[
          hashInt(`cascade|${spec.id}|${p}|primary`) % LLM_REASONS.length
        ],
      confidence: primaryConfidence,
      judgeId: null,
      llmConfigId: DEMO_LLM_CONFIG_ID,
    });

    if (!plan) {
      w.routings.push({
        id: `${spec.id}-route-${p}`,
        pairId: pair.id,
        roundId: spec.id,
        decision: "finalize_single",
        triggers: "[]",
        primaryConfidence,
        secondaryJobId: null,
        note: null,
      });
      w.labels.push({
        id: `${spec.id}-label-${p}`,
        projectId: DEMO_PROJECT_ID,
        queryId: pair.queryId,
        productId: pair.productId,
        grade: primaryGrade,
        fingerprint,
        version: 1,
        source: "llm",
        active: 1,
      });
      w.finalizedPairIds.push(pair.id);
      continue;
    }

    w.jobs.push({
      id: secondaryJobId,
      roundId: spec.id,
      pairId: pair.id,
      llmConfigId: DEMO_LLM_CONFIG_PRO_ID,
      status: "success",
      attempts: 1,
      promptVersion: 1,
      model: "demo-judge-pro",
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    w.judgments.push({
      id: `${spec.id}-j-${p}-2`,
      pairId: pair.id,
      assignmentId: null,
      source: "llm",
      grade: secondaryGrade,
      reason:
        LLM_REASONS[
          hashInt(`cascade|${spec.id}|${p}|secondary`) % LLM_REASONS.length
        ],
      confidence: secondaryConfidence,
      judgeId: null,
      llmConfigId: DEMO_LLM_CONFIG_PRO_ID,
    });
    w.routings.push({
      id: `${spec.id}-route-${p}`,
      pairId: pair.id,
      roundId: spec.id,
      decision: "escalate",
      triggers: JSON.stringify([plan.trigger]),
      primaryConfidence,
      secondaryJobId,
      note: null,
    });

    if (!plan.disagree) {
      w.labels.push({
        id: `${spec.id}-label-${p}`,
        projectId: DEMO_PROJECT_ID,
        queryId: pair.queryId,
        productId: pair.productId,
        grade: primaryGrade,
        fingerprint,
        version: 1,
        source: "llm",
        active: 1,
      });
      w.finalizedPairIds.push(pair.id);
    } else if (plan.resolved) {
      accumulateArbitration(
        w,
        pair,
        fingerprint,
        [],
        primaryGrade,
        secondaryGrade,
        `${spec.id}-arb-${p}`,
      );
    } else {
      w.arbitrationPairIds.push(pair.id);
    }
  }
  await flushRoundWrites(db, w);

  const config = {
    top_n: 3,
    judging: {
      mode: "llm_cascade",
      llm_config_ids: [DEMO_LLM_CONFIG_ID, DEMO_LLM_CONFIG_PRO_ID],
      routing: {
        confidence_threshold: 0.8,
        audit_ratio: 0.1,
        confidence_trigger: true,
        new_category_ratio: 1.0,
        slice_categories: sliceCategories,
      },
    },
  };
  await db
    .update(evalRounds)
    .set({ config: JSON.stringify(config), status: spec.finalStatus })
    .where(eq(evalRounds.id, spec.id));
}

const R1_OFFSETS = [0, 2, 4, 6, 8];
const R2_OFFSETS = [0, 2, 4, 9, 11]; // first three repeat round 1 (reuse)
const R3_OFFSETS = [1, 3, 7]; // never labeled in rounds 1–2

export async function seedDemoRounds(db: Database): Promise<void> {
  await seedRound1(db);
  await seedGoldenAndLlm(db);
  await seedRound2(db);
  await seedRound3(db);
  await seedCascadeRound(db, {
    id: DEMO_ROUND_4_ID,
    name: "第 4 轮 · AI 级联（基线）",
    createdAt: daysAgo(0.5),
    finalStatus: "done",
    variant: "baseline",
    resolvedDisagreements: 2,
  });
  await seedCascadeRound(db, {
    id: DEMO_ROUND_5_ID,
    name: "第 5 轮 · AI 级联（回归）",
    createdAt: new Date(),
    finalStatus: "arbitrating",
    variant: "regression",
    resolvedDisagreements: 1,
  });
}
