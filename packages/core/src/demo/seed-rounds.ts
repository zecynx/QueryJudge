import { and, asc, eq, sql } from "drizzle-orm";
import type { Database, DrizzleDb } from "../db/database";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldenResults,
  goldenTasks,
  goldLabels,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  llmJobs,
  pairs,
  productSnapshots,
  resampleRecords,
} from "../db/schema";
import { persistQueryResults, type PersistItem } from "../judging/persist-pairs";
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
} from "./constants";
import {
  DEMO_PRODUCTS,
  DEMO_QUERIES,
  DEMO_ROUND_PLANS,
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

/** Snapshot fingerprints for a round, keyed by snapshot id. */
async function snapshotFingerprints(
  db: Database,
  roundId: string,
): Promise<Map<string, string>> {
  const rows = await db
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
      createdAt: daysAgo(6),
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
      createdAt: daysAgo(5),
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

export async function seedDemoRounds(db: Database): Promise<void> {
  await seedRound1(db);
  await seedGoldenAndLlm(db);
}
