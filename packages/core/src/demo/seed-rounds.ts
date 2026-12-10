import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database, DrizzleDb } from "../db/database";
import {
  arbitrations,
  assignments,
  evalRounds,
  fetchJobs,
  goldenResults,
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
  resampleRecords,
} from "../db/schema";
import { persistQueryResults, type PersistItem } from "../judging/persist-pairs";
import { detectReuse } from "../judging/reuse";
import { weightedCohensKappa } from "../judging/kappa";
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
  DEMO_ROUND_6_ID,
} from "./constants";
import {
  DEMO_PRODUCTS,
  DEMO_QUERIES,
  DEMO_ROUND_PLANS,
  DEMO_SLICE_CATEGORY,
  type DemoGrade,
  type DemoProduct,
  type DemoRankItem,
  type DemoRoundKey,
} from "./fixtures";
import { batchInChunks, type StatementBuilder } from "./seed-base";

/** Mirrors the project default (projects.fingerprint_fields). */
const FINGERPRINT_FIELDS = ["title", "category", "image_url", "price"];
const LLM_MODEL = "demo-judge-mini";

const PRODUCT_BY_ID = new Map<string, DemoProduct>(
  DEMO_PRODUCTS.map((product) => [product.productId, product]),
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

async function insertRound(
  db: Database,
  id: string,
  name: string,
  config: unknown,
  createdAt: Date,
  searchSourceId: string | null = null,
): Promise<void> {
  await db.insert(evalRounds).values({
    id,
    projectId: DEMO_PROJECT_ID,
    name,
    status: "draft",
    config: JSON.stringify(config),
    searchSourceId,
    querySetId: DEMO_QUERY_SET_BENCHMARK_ID,
    createdAt,
  });
}

function persistItem(item: DemoRankItem, rank: number): PersistItem {
  const product = PRODUCT_BY_ID.get(item.productId);
  if (!product) throw new Error(`unknown demo product ${item.productId}`);
  return {
    product_id: product.productId,
    title: item.snapshot?.title ?? product.title,
    category: product.category,
    image_url: null,
    price: item.snapshot?.price ?? product.price,
    attrs: item.snapshot?.attrs ?? product.attrs,
    rank,
  };
}

/** Persists one round's 100 planned pairs (10 queries × top 10). */
async function persistRound(
  db: Database,
  roundId: string,
  planKey: DemoRoundKey,
  humanVotesRequired: number,
): Promise<void> {
  const plan = DEMO_ROUND_PLANS[planKey];
  for (const query of DEMO_QUERIES) {
    const items = plan.rankings[query.id];
    if (!items) throw new Error(`missing ${planKey} plan for ${query.id}`);
    await persistQueryResults(
      db,
      { id: roundId, projectId: DEMO_PROJECT_ID },
      { id: query.id },
      items.map((item, index) => persistItem(item, index + 1)),
      FINGERPRINT_FIELDS,
      humanVotesRequired,
    );
  }
}

/** Snapshot capture times follow the round's createdAt so the invalidation
 *  queue's "previous snapshot" lookup deterministically picks the latest
 *  earlier round (R5 for the R6 draft). */
async function stampSnapshots(
  db: Database,
  roundId: string,
  capturedAt: Date,
): Promise<void> {
  await db
    .update(productSnapshots)
    .set({ capturedAt })
    .where(eq(productSnapshots.roundId, roundId));
}

/** Snapshot fingerprints for a round, keyed by snapshot id. */
async function snapshotFingerprints(
  db: Database,
  roundId: string,
): Promise<Map<string, string>> {  const rows = await db
    .select({ id: productSnapshots.id, fingerprint: productSnapshots.fingerprint })
    .from(productSnapshots)
    .where(eq(productSnapshots.roundId, roundId));
  return new Map(rows.map((row) => [row.id, row.fingerprint]));
}

type SeedPair = typeof pairs.$inferSelect;

interface RoundWrites {
  assignments: (typeof assignments.$inferInsert)[];
  judgments: (typeof judgments.$inferInsert)[];
  arbitrations: (typeof arbitrations.$inferInsert)[];
  labels: (typeof goldLabels.$inferInsert)[];
  routings: (typeof llmCascadeRoutings.$inferInsert)[];
  jobs: (typeof llmJobs.$inferInsert)[];
  resamples: (typeof resampleRecords.$inferInsert)[];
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
    resamples: [],
    finalizedPairIds: [],
    ratingPairIds: [],
    arbitrationPairIds: [],
  };
}

async function flushRoundWrites(db: Database, w: RoundWrites): Promise<void> {
  await batchInChunks(db, () => [
    ...w.assignments.map((row) => (tx: DrizzleDb) => tx.insert(assignments).values(row)),
    ...w.judgments.map((row) => (tx: DrizzleDb) => tx.insert(judgments).values(row)),
    ...w.arbitrations.map((row) => (tx: DrizzleDb) => tx.insert(arbitrations).values(row)),
    ...w.labels.map((row) => (tx: DrizzleDb) => tx.insert(goldLabels).values(row)),
    ...w.routings.map((row) => (tx: DrizzleDb) => tx.insert(llmCascadeRoutings).values(row)),
    ...w.jobs.map((row) => (tx: DrizzleDb) => tx.insert(llmJobs).values(row)),
    ...w.resamples.map((row) => (tx: DrizzleDb) => tx.insert(resampleRecords).values(row)),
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

/** Accumulates one agreed pair's v1 gold label plus the status flip. */
function accumulateAgreement(
  w: RoundWrites,
  pair: SeedPair,
  fingerprint: string,
  grade: number,
  source: "human" | "human_llm" | "llm",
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

/** Accumulates an arbitration ruling + arbitration judgment + v1 label.
 *  The final grade is explicit: the demo plan is the source of truth, not a
 *  hash of the two votes. */
function accumulateArbitration(
  w: RoundWrites,
  pair: SeedPair,
  fingerprint: string,
  overruledAssignmentIds: string[],
  gradeA: number,
  gradeB: number,
  finalGrade: number,
  id: string,
): void {
  const reason = "复核商品详情与查询意图后裁定";
  w.arbitrations.push({
    id,
    pairId: pair.id,
    arbitratorId: DEMO_ARBITRATOR_ID,
    grade: finalGrade,
    reason,
    overruledAssignmentIds: JSON.stringify(overruledAssignmentIds),
  });
  w.judgments.push({
    id: `${id}-j`,
    pairId: pair.id,
    assignmentId: null,
    source: "arbitration",
    grade: finalGrade,
    reason,
    judgeId: DEMO_ARBITRATOR_ID,
  });
  w.labels.push({
    id: `${id}-label`,
    projectId: DEMO_PROJECT_ID,
    queryId: pair.queryId,
    productId: pair.productId,
    grade: finalGrade,
    fingerprint,
    version: 1,
    source: "arbitration",
    active: 1,
  });
  w.finalizedPairIds.push(pair.id);
  // Keep the historical vote values reachable for callers that need them.
  void gradeA;
  void gradeB;
}

/** Accumulates one submitted resample (audit) assignment + judgment + record. */
function accumulateResample(
  w: RoundWrites,
  pair: SeedPair,
  originalGrade: number,
  regrade: number,
  userId: string,
  id: string,
): void {
  const assignmentId = `${id}-a`;
  w.assignments.push({
    id: assignmentId,
    pairId: pair.id,
    userId,
    kind: "resample",
    seq: 1,
    status: "submitted",
    submittedAt: new Date(),
  });
  w.judgments.push({
    id: `${id}-j`,
    pairId: pair.id,
    assignmentId,
    source: "resample",
    grade: regrade,
    reason: reasonFor(regrade),
    judgeId: userId,
  });
  w.resamples.push({
    id: `${id}-rec`,
    roundId: pair.roundId,
    pairId: pair.id,
    originalGrade,
    regrade,
    overturned: regrade === originalGrade ? 0 : 1,
  });
}

/** Round 1: 100 pairs, two blind human votes each, 80 agreements and 20
 *  arbitrations. The plan grade is the final truth; disagreements are chosen
 *  deterministically (every fifth pair) so counts never drift. */
async function seedRound1(db: Database): Promise<void> {
  await insertRound(
    db,
    DEMO_ROUND_1_ID,
    "第 1 轮 · 人工双盲基线",
    { top_n: 10, judging: { mode: "human", llm_config_ids: [] } },
    daysAgo(14),
  );
  await persistRound(db, DEMO_ROUND_1_ID, "r1", 2);
  await stampSnapshots(db, DEMO_ROUND_1_ID, daysAgo(14));

  const plan = DEMO_ROUND_PLANS.r1;
  const roundPairs = await db
    .select()
    .from(pairs)
    .where(eq(pairs.roundId, DEMO_ROUND_1_ID))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, DEMO_ROUND_1_ID);
  const finalGradeOf = new Map(
    Object.entries(plan.rankings).flatMap(([queryId, items]) =>
      items.map((item) => [`${queryId}|${item.productId}`, item.grade] as const),
    ),
  );

  const w = emptyWrites();
  const arbitrationPairs: Array<{ pair: SeedPair; raters: string[] }> = [];
  for (let p = 0; p < roundPairs.length; p++) {
    const pair = roundPairs[p];
    const grade = finalGradeOf.get(`${pair.queryId}|${pair.productId}`);
    if (grade === undefined) throw new Error(`no plan grade for ${pair.queryId}|${pair.productId}`);
    const fingerprint = fingerprints.get(pair.snapshotId)!;
    const disagree = p % 5 === 4;
    const raterA =
      p % 3 === 0 ? DEMO_RATER_USER_ID : DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const raterB = DEMO_RATER_IDS[(p + 1) % DEMO_RATER_IDS.length];
    const gradeA = grade;
    const gradeB = disagree ? differ(grade) : grade;
    const a1 = `demo-r1-a-${p}-1`;
    const a2 = `demo-r1-a-${p}-2`;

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
        id: `demo-r1-j-${p}-1`,
        pairId: pair.id,
        assignmentId: a1,
        source: "human",
        grade: gradeA,
        reason: reasonFor(gradeA),
        judgeId: raterA,
      },
      {
        id: `demo-r1-j-${p}-2`,
        pairId: pair.id,
        assignmentId: a2,
        source: "human",
        grade: gradeB,
        reason: reasonFor(gradeB),
        judgeId: raterB,
      },
    );

    if (disagree) {
      arbitrationPairs.push({ pair, raters: [raterA, raterB] });
      accumulateArbitration(
        w,
        pair,
        fingerprint,
        [a1, a2],
        gradeA,
        gradeB,
        grade,
        `demo-r1-arb-${p}`,
      );
    } else {
      accumulateAgreement(w, pair, fingerprint, grade, "human", `demo-r1-label-${p}`);
    }
  }

  // Two audit resamples on arbitration-finalized pairs, both upheld. They
  // keep the arbitrator's upheld_rate non-null and give the performance page
  // a real "resample reviewed" trail.
  for (let i = 0; i < 2; i++) {
    const entry = arbitrationPairs[i];
    if (!entry) break;
    const grade = finalGradeOf.get(`${entry.pair.queryId}|${entry.pair.productId}`)!;
    const userId = [DEMO_RATER_USER_ID, ...DEMO_RATER_IDS].find(
      (id) => !entry.raters.includes(id),
    )!;
    accumulateResample(w, entry.pair, grade, grade, userId, `demo-r1-resample-${i}`);
  }
  await flushRoundWrites(db, w);

  await db
    .update(evalRounds)
    .set({ status: "done" })
    .where(eq(evalRounds.id, DEMO_ROUND_1_ID));
}

/** Golden bank from round-1 labels, two calibrated LLM judges, and the
 *  round-1 in-task golden probes (10 serves, 9 correct). */
async function seedGoldenAndLlm(db: Database): Promise<void> {
  const labels = await db
    .select()
    .from(goldLabels)
    .where(and(eq(goldLabels.projectId, DEMO_PROJECT_ID), eq(goldLabels.active, 1)))
    .orderBy(asc(goldLabels.queryId), asc(goldLabels.productId));
  const step = Math.max(1, Math.floor(labels.length / 20));
  const picked = labels.filter((_, i) => i % step === 0).slice(0, 20);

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
      createdAt: daysAgo(10),
      isCorrect: (i: number) => i % 7 !== 0,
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
      createdAt: daysAgo(9),
      isCorrect: (i: number) => i !== 7,
    },
  ] as const;

  const goldenRater = (index: number): string =>
    index % 4 === 0 ? DEMO_RATER_USER_ID : DEMO_RATER_IDS[index % DEMO_RATER_IDS.length];

  const inTask = picked.slice(0, 10).map((label, i) => {
    const correct = i !== 9;
    return {
      taskId: `demo-gt-${i + 1}`,
      expected: label.grade,
      answer: correct ? label.grade : differ(label.grade),
      correct: correct ? 1 : 0,
      userId: goldenRater(i),
    };
  });

  await batchInChunks(db, () => {
    const statements: StatementBuilder[] = [];

    picked.forEach((label, i) => {
      statements.push((tx: DrizzleDb) =>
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
    });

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
          confidence: correct ? 0.88 + (i % 5) * 0.01 : 0.2 + (i % 3) * 0.03,
          createdAt: plan.createdAt,
          updatedAt: plan.createdAt,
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
            updatedAt: plan.createdAt,
          }),
        ...items.map((item) => (tx: DrizzleDb) =>
          tx.insert(llmCalibrationItems).values(item),
        ),
      );
    }

    inTask.forEach((probe, i) => {
      const assignmentId = `demo-r1-golden-a-${i + 1}`;
      statements.push(
        (tx: DrizzleDb) =>
          tx.insert(assignments).values({
            id: assignmentId,
            pairId: null,
            userId: probe.userId,
            kind: "golden",
            seq: 1,
            status: "submitted",
            submittedAt: new Date(),
            goldenTaskId: probe.taskId,
            roundId: DEMO_ROUND_1_ID,
          }),
        (tx: DrizzleDb) =>
          tx.insert(goldenResults).values({
            id: `demo-r1-golden-res-${i + 1}`,
            goldenTaskId: probe.taskId,
            userId: probe.userId,
            assignmentId,
            grade: probe.answer,
            correct: probe.correct,
            reason: reasonFor(probe.answer),
            context: "in_task",
            createdAt: new Date(),
          }),
        (tx: DrizzleDb) =>
          tx
            .update(goldenTasks)
            .set({ useCount: sql`${goldenTasks.useCount} + 1` })
            .where(eq(goldenTasks.id, probe.taskId)),
      );
    });

    return statements;
  });
}

function gradesForPlan(planKey: DemoRoundKey): Map<string, number> {
  const plan = DEMO_ROUND_PLANS[planKey];
  return new Map(
    Object.entries(plan.rankings).flatMap(([queryId, items]) =>
      items.map((item) => [`${queryId}|${item.productId}`, item.grade] as const),
    ),
  );
}

async function seedFetchJobs(db: Database, roundId: string): Promise<void> {
  await batchInChunks(db, () =>
    DEMO_QUERIES.map((query) => (tx: DrizzleDb) =>
      tx.insert(fetchJobs).values({
        id: `${roundId}-fetch-${query.id}`,
        roundId,
        queryId: query.id,
        status: "success",
        attempts: 1,
      }),
    ),
  );
}

/** Round 2: human + one LLM vote on the 30 fresh pairs; 70 pairs reuse R1
 *  labels automatically. 24 fresh pairs agree → human_llm labels; 6
 *  disagree → arbitration. */
async function seedRound2(db: Database): Promise<void> {
  await insertRound(
    db,
    DEMO_ROUND_2_ID,
    "第 2 轮 · AI + 人",
    { top_n: 10, judging: { mode: "human_llm", llm_config_ids: [DEMO_LLM_CONFIG_ID] } },
    daysAgo(8),
    "demo-ss-es",
  );
  await persistRound(db, DEMO_ROUND_2_ID, "r2", 1);
  await stampSnapshots(db, DEMO_ROUND_2_ID, daysAgo(8));
  await detectReuse(db, DEMO_ROUND_2_ID);

  const freshPairs = await db
    .select()
    .from(pairs)
    .where(and(eq(pairs.roundId, DEMO_ROUND_2_ID), eq(pairs.status, "pending")))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, DEMO_ROUND_2_ID);
  const grades = gradesForPlan("r2");

  const w = emptyWrites();
  for (let p = 0; p < freshPairs.length; p++) {
    const pair = freshPairs[p];
    const grade = grades.get(`${pair.queryId}|${pair.productId}`);
    if (grade === undefined) throw new Error(`no R2 grade for ${pair.queryId}|${pair.productId}`);
    const disagree = p % 5 === 4;
    const humanGrade = disagree ? differ(grade) : grade;
    const rater = DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const assignmentId = `demo-r2-a-${p}`;

    w.assignments.push({
      id: assignmentId,
      pairId: pair.id,
      userId: rater,
      kind: "initial",
      seq: 1,
      status: "submitted",
      submittedAt: new Date(),
    });
    w.judgments.push(
      {
        id: `demo-r2-j-llm-${p}`,
        pairId: pair.id,
        assignmentId: null,
        source: "llm",
        grade,
        reason: LLM_REASONS[hashInt(`llm-r2|${p}`) % LLM_REASONS.length],
        judgeId: null,
        llmConfigId: DEMO_LLM_CONFIG_ID,
      },
      {
        id: `demo-r2-j-human-${p}`,
        pairId: pair.id,
        assignmentId,
        source: "human",
        grade: humanGrade,
        reason: reasonFor(humanGrade),
        judgeId: rater,
      },
    );
    w.jobs.push({
      id: `demo-r2-llmjob-${p}`,
      roundId: DEMO_ROUND_2_ID,
      pairId: pair.id,
      llmConfigId: DEMO_LLM_CONFIG_ID,
      status: "success",
      attempts: 1,
      promptVersion: 1,
      model: LLM_MODEL,
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });

    if (disagree) {
      accumulateArbitration(
        w,
        pair,
        fingerprints.get(pair.snapshotId)!,
        [assignmentId],
        grade,
        humanGrade,
        grade,
        `demo-r2-arb-${p}`,
      );
    } else {
      accumulateAgreement(
        w,
        pair,
        fingerprints.get(pair.snapshotId)!,
        grade,
        "human_llm",
        `demo-r2-label-${p}`,
      );
    }
  }
  await flushRoundWrites(db, w);
  await seedFetchJobs(db, DEMO_ROUND_2_ID);

  await db
    .update(evalRounds)
    .set({ status: "done" })
    .where(eq(evalRounds.id, DEMO_ROUND_2_ID));
}

/** Round 3: two LLM votes per fresh pair; 80 pairs reuse prior labels. */
async function seedRound3(db: Database): Promise<void> {
  await insertRound(
    db,
    DEMO_ROUND_3_ID,
    "第 3 轮 · AI 双评",
    {
      top_n: 10,
      judging: {
        mode: "llm_panel",
        llm_config_ids: [DEMO_LLM_CONFIG_ID, DEMO_LLM_CONFIG_PRO_ID],
      },
    },
    daysAgo(6),
    "demo-ss-es",
  );
  await persistRound(db, DEMO_ROUND_3_ID, "r3", 0);
  await stampSnapshots(db, DEMO_ROUND_3_ID, daysAgo(6));
  await detectReuse(db, DEMO_ROUND_3_ID);

  const freshPairs = await db
    .select()
    .from(pairs)
    .where(and(eq(pairs.roundId, DEMO_ROUND_3_ID), eq(pairs.status, "pending")))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, DEMO_ROUND_3_ID);
  const grades = gradesForPlan("r3");

  const w = emptyWrites();
  for (let p = 0; p < freshPairs.length; p++) {
    const pair = freshPairs[p];
    const grade = grades.get(`${pair.queryId}|${pair.productId}`);
    if (grade === undefined) throw new Error(`no R3 grade for ${pair.queryId}|${pair.productId}`);
    const disagree = p % 5 === 0;
    const secondaryGrade = disagree ? differ(grade) : grade;

    w.judgments.push(
      {
        id: `demo-r3-j-mini-${p}`,
        pairId: pair.id,
        assignmentId: null,
        source: "llm",
        grade,
        reason: LLM_REASONS[hashInt(`llm-r3|${p}|mini`) % LLM_REASONS.length],
        judgeId: null,
        llmConfigId: DEMO_LLM_CONFIG_ID,
      },
      {
        id: `demo-r3-j-pro-${p}`,
        pairId: pair.id,
        assignmentId: null,
        source: "llm",
        grade: secondaryGrade,
        reason: LLM_REASONS[hashInt(`llm-r3|${p}|pro`) % LLM_REASONS.length],
        judgeId: null,
        llmConfigId: DEMO_LLM_CONFIG_PRO_ID,
      },
    );
    w.jobs.push(
      {
        id: `demo-r3-llmjob-mini-${p}`,
        roundId: DEMO_ROUND_3_ID,
        pairId: pair.id,
        llmConfigId: DEMO_LLM_CONFIG_ID,
        status: "success",
        attempts: 1,
        promptVersion: 1,
        model: LLM_MODEL,
        promptTemplate: DEFAULT_PROMPT_TEMPLATE,
      },
      {
        id: `demo-r3-llmjob-pro-${p}`,
        roundId: DEMO_ROUND_3_ID,
        pairId: pair.id,
        llmConfigId: DEMO_LLM_CONFIG_PRO_ID,
        status: "success",
        attempts: 1,
        promptVersion: 1,
        model: "demo-judge-pro",
        promptTemplate: DEFAULT_PROMPT_TEMPLATE,
      },
    );

    if (disagree) {
      accumulateArbitration(
        w,
        pair,
        fingerprints.get(pair.snapshotId)!,
        [],
        grade,
        secondaryGrade,
        grade,
        `demo-r3-arb-${p}`,
      );
    } else {
      accumulateAgreement(
        w,
        pair,
        fingerprints.get(pair.snapshotId)!,
        grade,
        "llm",
        `demo-r3-label-${p}`,
      );
    }
  }
  await flushRoundWrites(db, w);
  await seedFetchJobs(db, DEMO_ROUND_3_ID);

  await db
    .update(evalRounds)
    .set({ status: "done" })
    .where(eq(evalRounds.id, DEMO_ROUND_3_ID));
}

interface CascadeSpec {
  id: string;
  name: string;
  createdAt: Date;
  finalStatus: "done" | "arbitrating";
  singleCount: number;
  confidenceCount: number;
  auditCount: number;
  disagreeCount: number;
  pendingDisagreements: number;
}

/** One cascade round: primary vote on every fresh pair, secondary vote on
 *  escalated pairs, one routing row per fresh pair. Trigger counts and
 *  single/escalate splits are explicit so routing reports and health cards
 *  agree with the plan. */
async function seedCascadeRound(db: Database, spec: CascadeSpec): Promise<void> {
  const planKey = spec.id === DEMO_ROUND_4_ID ? "r4" : "r5";
  await insertRound(
    db,
    spec.id,
    spec.name,
    { top_n: 10, judging: { mode: "llm_cascade", llm_config_ids: [] } },
    spec.createdAt,
    "demo-ss-es",
  );
  await persistRound(db, spec.id, planKey, 0);
  await stampSnapshots(db, spec.id, spec.createdAt);
  await detectReuse(db, spec.id);

  const freshPairs = await db
    .select()
    .from(pairs)
    .where(and(eq(pairs.roundId, spec.id), eq(pairs.status, "pending")))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));
  const fingerprints = await snapshotFingerprints(db, spec.id);
  const grades = gradesForPlan(planKey);

  const slicePairs = freshPairs.filter((pair) => pair.queryId === "demo-q-9");
  const nonSlice = freshPairs.filter((pair) => pair.queryId !== "demo-q-9");
  const confidencePairs = nonSlice.slice(0, spec.confidenceCount);
  const auditPairs = nonSlice.slice(
    spec.confidenceCount,
    spec.confidenceCount + spec.auditCount,
  );
  const singlePairs = nonSlice.slice(spec.confidenceCount + spec.auditCount);

  if (slicePairs.length !== 10) {
    throw new Error(`cascade slice expected 10 fresh kids pairs, got ${slicePairs.length}`);
  }
  if (singlePairs.length !== spec.singleCount) {
    throw new Error(`cascade expected ${spec.singleCount} singles, got ${singlePairs.length}`);
  }

  const triggerOf = new Map<string, "slice" | "confidence" | "audit">();
  for (const pair of slicePairs) triggerOf.set(pair.id, "slice");
  for (const pair of confidencePairs) triggerOf.set(pair.id, "confidence");
  for (const pair of auditPairs) triggerOf.set(pair.id, "audit");

  const w = emptyWrites();
  let disagreementIndex = 0;
  for (let p = 0; p < freshPairs.length; p++) {
    const pair = freshPairs[p];
    const grade = grades.get(`${pair.queryId}|${pair.productId}`);
    if (grade === undefined) {
      throw new Error(`no ${planKey} grade for ${pair.queryId}|${pair.productId}`);
    }
    const trigger = triggerOf.get(pair.id);
    const escalated = trigger !== undefined;
    const primaryConfidence =
      trigger === "confidence" ? 0.55 + (p % 10) / 100 : 0.88 + (p % 10) / 100;
    const primaryJobId = `${spec.id}-job-${p}`;

    w.jobs.push({
      id: primaryJobId,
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
      grade,
      reason: LLM_REASONS[hashInt(`cascade|${spec.id}|${p}|primary`) % LLM_REASONS.length],
      confidence: primaryConfidence,
      judgeId: null,
      llmConfigId: DEMO_LLM_CONFIG_ID,
    });

    if (!escalated) {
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
        grade,
        fingerprint: fingerprints.get(pair.snapshotId)!,
        version: 1,
        source: "llm",
        active: 1,
      });
      w.finalizedPairIds.push(pair.id);
      continue;
    }

    const disagree =
      trigger === "confidence" && disagreementIndex < spec.disagreeCount;
    if (disagree) disagreementIndex += 1;
    const secondaryGrade = disagree ? differ(grade) : grade;
    const secondaryJobId = `${spec.id}-job2-${p}`;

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
      reason: LLM_REASONS[hashInt(`cascade|${spec.id}|${p}|secondary`) % LLM_REASONS.length],
      confidence: 0.9 + (p % 5) / 100,
      judgeId: null,
      llmConfigId: DEMO_LLM_CONFIG_PRO_ID,
    });
    w.routings.push({
      id: `${spec.id}-route-${p}`,
      pairId: pair.id,
      roundId: spec.id,
      decision: "escalate",
      triggers: JSON.stringify([trigger]),
      primaryConfidence,
      secondaryJobId,
      note: null,
    });

    if (!disagree) {
      w.labels.push({
        id: `${spec.id}-label-${p}`,
        projectId: DEMO_PROJECT_ID,
        queryId: pair.queryId,
        productId: pair.productId,
        grade,
        fingerprint: fingerprints.get(pair.snapshotId)!,
        version: 1,
        source: "llm",
        active: 1,
      });
      w.finalizedPairIds.push(pair.id);
      continue;
    }

    const pending =
      spec.pendingDisagreements > 0 &&
      trigger === "confidence" &&
      disagreementIndex > spec.disagreeCount - spec.pendingDisagreements;
    if (pending) {
      w.arbitrationPairIds.push(pair.id);
    } else {
      accumulateArbitration(
        w,
        pair,
        fingerprints.get(pair.snapshotId)!,
        [],
        grade,
        secondaryGrade,
        grade,
        `${spec.id}-arb-${p}`,
      );
    }
  }
  await flushRoundWrites(db, w);
  await seedFetchJobs(db, spec.id);

  const config = {
    top_n: 10,
    judging: {
      mode: "llm_cascade",
      llm_config_ids: [DEMO_LLM_CONFIG_ID, DEMO_LLM_CONFIG_PRO_ID],
      routing: {
        confidence_threshold: 0.8,
        audit_ratio: 0.1,
        confidence_trigger: true,
        new_category_ratio: 0,
        slice_categories: [DEMO_SLICE_CATEGORY],
      },
    },
  };
  await db
    .update(evalRounds)
    .set({ config: JSON.stringify(config), status: spec.finalStatus })
    .where(eq(evalRounds.id, spec.id));
}

async function seedGoldenSet(
  db: Database,
  roundId: string,
  taskIds: string[],
): Promise<void> {
  const tasks = await db
    .select()
    .from(goldenTasks)
    .where(inArray(goldenTasks.id, taskIds))
    .orderBy(asc(goldenTasks.id));
  await batchInChunks(db, () =>
    tasks.flatMap((task, index) => {
      const userId =
        index % 4 === 0
          ? DEMO_RATER_USER_ID
          : DEMO_RATER_IDS[index % DEMO_RATER_IDS.length];
      const assignmentId = `${roundId}-golden-a-${index + 1}`;
      return [
        (tx: DrizzleDb) =>
          tx.insert(assignments).values({
            id: assignmentId,
            pairId: null,
            userId,
            kind: "golden",
            seq: 1,
            status: "submitted",
            submittedAt: new Date(),
            goldenTaskId: task.id,
            roundId,
          }),
        (tx: DrizzleDb) =>
          tx.insert(goldenResults).values({
            id: `${roundId}-golden-res-${index + 1}`,
            goldenTaskId: task.id,
            userId,
            assignmentId,
            grade: task.grade,
            correct: 1,
            reason: null,
            context: "in_task",
            createdAt: new Date(),
          }),
        (tx: DrizzleDb) =>
          tx
            .update(goldenTasks)
            .set({ useCount: sql`${goldenTasks.useCount} + 1` })
            .where(eq(goldenTasks.id, task.id)),
      ];
    }),
  );
}

/** Resample audit evidence: R4 has 3 submitted audits including one
 *  overturned pair that is re-arbitrated to a v2 label; R5 has 2 upheld
 *  audits and 4 claimable assignments for the demo rater. Also seeds the
 *  in-task golden probes for R2/R4/R5 (R1 probes come from seedGoldenAndLlm). */
async function seedQualityEvidence(db: Database): Promise<void> {
  const activeLabel = and(
    eq(goldLabels.queryId, pairs.queryId),
    eq(goldLabels.productId, pairs.productId),
    eq(goldLabels.active, 1),
  );
  const r4Candidates = await db
    .select({ pair: pairs, label: goldLabels })
    .from(pairs)
    .innerJoin(goldLabels, activeLabel)
    .innerJoin(llmCascadeRoutings, eq(llmCascadeRoutings.pairId, pairs.id))
    .where(
      and(
        eq(pairs.roundId, DEMO_ROUND_4_ID),
        eq(pairs.status, "finalized"),
        eq(pairs.reuseFlag, 0),
        eq(llmCascadeRoutings.decision, "finalize_single"),
      ),
    )
    .orderBy(asc(pairs.queryId), asc(pairs.rank))
    .limit(3);

  const r5Candidates = await db
    .select({ pair: pairs, label: goldLabels })
    .from(pairs)
    .innerJoin(goldLabels, activeLabel)
    .innerJoin(llmCascadeRoutings, eq(llmCascadeRoutings.pairId, pairs.id))
    .where(
      and(
        eq(pairs.roundId, DEMO_ROUND_5_ID),
        eq(pairs.status, "finalized"),
        eq(pairs.reuseFlag, 0),
        eq(llmCascadeRoutings.decision, "finalize_single"),
      ),
    )
    .orderBy(asc(pairs.queryId), asc(pairs.rank))
    .limit(6);

  const statements: StatementBuilder[] = [];

  r4Candidates.forEach(({ pair, label }, index) => {
    const overturn = index === 0;
    const regrade = overturn ? differ(label.grade) : label.grade;
    const assignmentId = `demo-r4-resample-a-${index}`;
    const userId = DEMO_RATER_IDS[index % DEMO_RATER_IDS.length];
    statements.push(
      (tx: DrizzleDb) =>
        tx.insert(assignments).values({
          id: assignmentId,
          pairId: pair.id,
          userId,
          kind: "resample",
          seq: 1,
          status: "submitted",
          submittedAt: new Date(),
        }),
      (tx: DrizzleDb) =>
        tx.insert(judgments).values({
          id: `demo-r4-resample-j-${index}`,
          pairId: pair.id,
          assignmentId,
          source: "resample",
          grade: regrade,
          reason: reasonFor(regrade),
          judgeId: userId,
        }),
      (tx: DrizzleDb) =>
        tx.insert(resampleRecords).values({
          id: `demo-r4-resample-rec-${index}`,
          roundId: DEMO_ROUND_4_ID,
          pairId: pair.id,
          originalGrade: label.grade,
          regrade,
          overturned: overturn ? 1 : 0,
        }),
    );
    if (!overturn) return;

    const v2Id = `demo-r4-resample-label-v2-${index}`;
    statements.push(
      (tx: DrizzleDb) =>
        tx
          .update(goldLabels)
          .set({ active: 0, supersededBy: v2Id, updatedAt: new Date() })
          .where(eq(goldLabels.id, label.id)),
      (tx: DrizzleDb) =>
        tx.insert(goldLabels).values({
          id: v2Id,
          projectId: DEMO_PROJECT_ID,
          queryId: pair.queryId,
          productId: pair.productId,
          grade: regrade,
          fingerprint: label.fingerprint,
          version: 2,
          source: "arbitration",
          active: 1,
        }),
      (tx: DrizzleDb) =>
        tx.insert(arbitrations).values({
          id: `demo-r4-resample-arb-${index}`,
          pairId: pair.id,
          arbitratorId: DEMO_ARBITRATOR_ID,
          grade: regrade,
          reason: "审计重评翻案后复核商品详情并裁定",
          overruledAssignmentIds: "[]",
        }),
      (tx: DrizzleDb) =>
        tx.insert(judgments).values({
          id: `demo-r4-resample-arb-j-${index}`,
          pairId: pair.id,
          assignmentId: null,
          source: "arbitration",
          grade: regrade,
          reason: "审计重评翻案后复核商品详情并裁定",
          judgeId: DEMO_ARBITRATOR_ID,
        }),
    );
  });

  r5Candidates.slice(0, 2).forEach(({ pair, label }, index) => {
    const assignmentId = `demo-r5-resample-a-${index}`;
    const userId = DEMO_RATER_IDS[index % DEMO_RATER_IDS.length];
    statements.push(
      (tx: DrizzleDb) =>
        tx.insert(assignments).values({
          id: assignmentId,
          pairId: pair.id,
          userId,
          kind: "resample",
          seq: 1,
          status: "submitted",
          submittedAt: new Date(),
        }),
      (tx: DrizzleDb) =>
        tx.insert(judgments).values({
          id: `demo-r5-resample-j-${index}`,
          pairId: pair.id,
          assignmentId,
          source: "resample",
          grade: label.grade,
          reason: reasonFor(label.grade),
          judgeId: userId,
        }),
      (tx: DrizzleDb) =>
        tx.insert(resampleRecords).values({
          id: `demo-r5-resample-rec-${index}`,
          roundId: DEMO_ROUND_5_ID,
          pairId: pair.id,
          originalGrade: label.grade,
          regrade: label.grade,
          overturned: 0,
        }),
    );
  });

  r5Candidates.slice(2).forEach(({ pair }, index) => {
    statements.push((tx: DrizzleDb) =>
      tx.insert(assignments).values({
        id: `demo-r5-audit-a-${index}`,
        pairId: pair.id,
        userId: DEMO_RATER_USER_ID,
        kind: "resample",
        seq: 1,
        status: "assigned",
      }),
    );
  });

  await batchInChunks(db, () => statements);

  await seedGoldenSet(db, DEMO_ROUND_2_ID, [
    "demo-gt-11", "demo-gt-12", "demo-gt-13", "demo-gt-14",
    "demo-gt-15", "demo-gt-16", "demo-gt-17", "demo-gt-18",
  ]);
  await seedGoldenSet(db, DEMO_ROUND_4_ID, [
    "demo-gt-1", "demo-gt-2", "demo-gt-3",
    "demo-gt-4", "demo-gt-5", "demo-gt-6",
  ]);
  await seedGoldenSet(db, DEMO_ROUND_5_ID, [
    "demo-gt-7", "demo-gt-8", "demo-gt-9",
    "demo-gt-10", "demo-gt-11", "demo-gt-12",
  ]);
}

/** Round 6: the final recall refresh, deliberately left in draft. Its 100
 *  pairs are the R5 ranking with five snapshot changes: 95 pairs reuse R5
 *  labels and 5 enter the invalidation queue. R5's one pending-arbitration
 *  key is swapped for an older active-label key so the draft has no pending
 *  pairs (the reuse/rejudge queue is the only work left). */
async function seedRound6(db: Database): Promise<void> {
  const createdAt = new Date();
  const config = {
    top_n: 10,
    judging: {
      mode: "llm_cascade",
      llm_config_ids: [DEMO_LLM_CONFIG_ID, DEMO_LLM_CONFIG_PRO_ID],
      routing: {
        confidence_threshold: 0.8,
        audit_ratio: 0.1,
        confidence_trigger: true,
        new_category_ratio: 0,
        slice_categories: [DEMO_SLICE_CATEGORY],
      },
    },
  };
  await insertRound(
    db,
    DEMO_ROUND_6_ID,
    "第 6 轮 · 下一版召回",
    config,
    createdAt,
    "demo-ss-es",
  );

  const pending = (
    await db
      .select()
      .from(pairs)
      .where(
        and(
          eq(pairs.roundId, DEMO_ROUND_5_ID),
          eq(pairs.status, "arbitration"),
        ),
      )
      .limit(1)
  )[0];

  let replacement: { queryId: string; productId: string; grade: DemoGrade } | null = null;
  if (pending) {
    const used = new Set(
      DEMO_ROUND_PLANS.r6.rankings[pending.queryId].map((item) => item.productId),
    );
    const label = (
      await db
        .select()
        .from(goldLabels)
        .where(
          and(
            eq(goldLabels.projectId, DEMO_PROJECT_ID),
            eq(goldLabels.queryId, pending.queryId),
            eq(goldLabels.active, 1),
          ),
        )
        .orderBy(asc(goldLabels.productId))
    ).find((row) => !used.has(row.productId));
    if (!label) {
      throw new Error(`no R6 fallback label for ${pending.queryId}`);
    }
    replacement = {
      queryId: pending.queryId,
      productId: label.productId,
      grade: label.grade as DemoGrade,
    };
  }

  for (const query of DEMO_QUERIES) {
    let items = DEMO_ROUND_PLANS.r6.rankings[query.id];
    if (replacement && replacement.queryId === query.id) {
      items = items.map((item) =>
        item.productId === pending.productId
          ? { productId: replacement!.productId, grade: replacement!.grade }
          : item,
      );
    }
    await persistQueryResults(
      db,
      { id: DEMO_ROUND_6_ID, projectId: DEMO_PROJECT_ID },
      { id: query.id },
      items.map((item, index) => persistItem(item, index + 1)),
      FINGERPRINT_FIELDS,
      0,
    );
  }
  await stampSnapshots(db, DEMO_ROUND_6_ID, createdAt);
  await detectReuse(db, DEMO_ROUND_6_ID);
  await seedFetchJobs(db, DEMO_ROUND_6_ID);
}

export async function seedDemoRounds(db: Database): Promise<void> {
  await seedRound1(db);
  await seedGoldenAndLlm(db);
  await seedRound2(db);
  await seedRound3(db);
  await seedCascadeRound(db, {
    id: DEMO_ROUND_4_ID,
    name: "第 4 轮 · AI 级联",
    createdAt: daysAgo(4),
    finalStatus: "done",
    singleCount: 49,
    confidenceCount: 4,
    auditCount: 7,
    disagreeCount: 3,
    pendingDisagreements: 0,
  });
  await seedCascadeRound(db, {
    id: DEMO_ROUND_5_ID,
    name: "第 5 轮 · AI 级联回归",
    createdAt: daysAgo(2),
    finalStatus: "arbitrating",
    singleCount: 42,
    confidenceCount: 2,
    auditCount: 6,
    disagreeCount: 1,
    pendingDisagreements: 1,
  });
  await seedQualityEvidence(db);
  await seedRound6(db);
}
