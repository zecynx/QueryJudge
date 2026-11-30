import { and, asc, eq } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldenTasks,
  goldLabels,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  llmJobs,
  pairs,
} from "../db/schema";
import { finalizePair } from "../judging/finalize";
import { persistQueryResults, type PersistItem } from "../judging/persist-pairs";
import { detectReuse } from "../judging/reuse";
import { resolvePairVotes } from "../judging/votes";
import { DEFAULT_PROMPT_TEMPLATE } from "../llm/prompt";
import {
  DEMO_ARBITRATOR_ID,
  DEMO_LLM_CONFIG_ID,
  DEMO_PROJECT_ID,
  DEMO_RATER_IDS,
  DEMO_ROUND_1_ID,
  DEMO_ROUND_2_ID,
  DEMO_ROUND_3_ID,
} from "./constants";
import { DEMO_PRODUCTS, DEMO_QUERIES, type DemoProduct } from "./fixtures";

/** Mirrors the project default (projects.fingerprint_fields). */
const FINGERPRINT_FIELDS = ["title", "category", "image_url", "price"];
const LLM_MODEL = "demo-judge-mini";

const PRODUCTS_BY_CATEGORY = new Map<string, DemoProduct[]>();
for (const p of DEMO_PRODUCTS) {
  const list = PRODUCTS_BY_CATEGORY.get(p.category) ?? [];
  list.push(p);
  PRODUCTS_BY_CATEGORY.set(p.category, list);
}

const QUERY_TEXT = new Map(DEMO_QUERIES.map((q, i) => [`demo-q-${i + 1}`, q.text]));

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
function itemsFor(queryId: string, offsets: number[]): PersistItem[] {
  const global = queryGlobalIndex(queryId);
  const category = DEMO_QUERIES[global].category;
  const pool = PRODUCTS_BY_CATEGORY.get(category)!;
  const k = DEMO_QUERIES.slice(0, global).filter((q) => q.category === category).length;
  return offsets.map((o, j) => {
    const p = pool[(k * 3 + o) % pool.length];
    return {
      product_id: p.productId,
      title: p.title,
      category: p.category,
      image_url: null,
      price: p.price,
      attrs: p.attrs,
      rank: j + 1,
    };
  });
}

const R1_OFFSETS = [0, 2, 4, 6, 8];
const R2_OFFSETS = [0, 2, 4, 9, 11]; // first three repeat round 1 (reuse)
const R3_OFFSETS = [1, 3, 7]; // never labeled in rounds 1–2

async function insertRound(
  db: DrizzleDb,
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

/** Two blind human votes on every pair of the round; agreements finalize
 * through the real vote-resolution path, disagreements through the real
 * arbitration write set (routes/arbitration.ts). */
async function judgePairsHuman(
  db: DrizzleDb,
  roundId: string,
  idPrefix: string,
): Promise<void> {
  const roundPairs = await db
    .select()
    .from(pairs)
    .where(eq(pairs.roundId, roundId))
    .orderBy(asc(pairs.queryId), asc(pairs.rank));

  for (let p = 0; p < roundPairs.length; p++) {
    const pair = roundPairs[p];
    const queryText = QUERY_TEXT.get(pair.queryId)!;
    const pairKey = `${pair.queryId}|${pair.productId}`;
    const raterA = DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const raterB = DEMO_RATER_IDS[(p + 1) % DEMO_RATER_IDS.length];
    const gradeA = baseGrade(queryText, pair.productId);
    const agree = hashInt(`agree|${pairKey}`) % 100 < 85;
    const gradeB = agree ? gradeA : differ(gradeA);
    const a1 = `${idPrefix}-a-${p}-1`;
    const a2 = `${idPrefix}-a-${p}-2`;

    await db.batch([
      db.insert(assignments).values({
        id: a1,
        pairId: pair.id,
        userId: raterA,
        kind: "initial",
        seq: 1,
        status: "submitted",
        submittedAt: new Date(),
      }),
      db.insert(assignments).values({
        id: a2,
        pairId: pair.id,
        userId: raterB,
        kind: "initial",
        seq: 2,
        status: "submitted",
        submittedAt: new Date(),
      }),
      db.insert(judgments).values({
        id: `${idPrefix}-j-${p}-1`,
        pairId: pair.id,
        assignmentId: a1,
        source: "human",
        grade: gradeA,
        reason: reasonFor(gradeA),
        judgeId: raterA,
      }),
      db.insert(judgments).values({
        id: `${idPrefix}-j-${p}-2`,
        pairId: pair.id,
        assignmentId: a2,
        source: "human",
        grade: gradeB,
        reason: reasonFor(gradeB),
        judgeId: raterB,
      }),
    ]);

    if (agree) {
      await resolvePairVotes(db, pair.id);
    } else {
      await arbitratePair(db, pair.id, pairKey, [a1, a2], gradeA, gradeB, `${idPrefix}-arb-${p}`);
    }
  }
}

/** The arbitration write set, mirroring routes/arbitration.ts: ruling row +
 * arbitration judgment + versioned gold label via finalizePair. */
async function arbitratePair(
  db: DrizzleDb,
  pairId: string,
  pairKey: string,
  overruledAssignmentIds: string[],
  gradeA: number,
  gradeB: number,
  id: string,
): Promise<void> {
  const grade = hashInt(`arb|${pairKey}`) % 2 === 0 ? gradeA : gradeB;
  const reason = "复核商品详情与查询意图后裁定";
  await db
    .update(pairs)
    .set({ status: "arbitration" })
    .where(eq(pairs.id, pairId));
  await db.batch([
    db.insert(arbitrations).values({
      id,
      pairId,
      arbitratorId: DEMO_ARBITRATOR_ID,
      grade,
      reason,
      overruledAssignmentIds: JSON.stringify(overruledAssignmentIds),
    }),
    db.insert(judgments).values({
      id: `${id}-j`,
      pairId,
      assignmentId: null,
      source: "arbitration",
      grade,
      reason,
      judgeId: DEMO_ARBITRATOR_ID,
    }),
  ]);
  await finalizePair(db, pairId, grade, "arbitration");
}

async function seedRound1(db: DrizzleDb): Promise<void> {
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
  await judgePairsHuman(db, DEMO_ROUND_1_ID, "demo-r1");
  await db
    .update(evalRounds)
    .set({ status: "done" })
    .where(eq(evalRounds.id, DEMO_ROUND_1_ID));
}

/** Golden bank drawn from round-1 finalized labels (the "从完结比对对收录"
 * path), plus the demo LLM config and one finished calibration run. */
async function seedGoldenAndLlm(db: DrizzleDb): Promise<void> {
  const labels = await db
    .select()
    .from(goldLabels)
    .where(eq(goldLabels.projectId, DEMO_PROJECT_ID))
    .orderBy(asc(goldLabels.queryId), asc(goldLabels.productId));
  const step = Math.max(1, Math.floor(labels.length / 20));
  const picked = labels.filter((_, i) => i % step === 0).slice(0, 20);

  for (let i = 0; i < picked.length; i++) {
    const label = picked[i];
    await db.insert(goldenTasks).values({
      id: `demo-gt-${i + 1}`,
      projectId: DEMO_PROJECT_ID,
      queryId: label.queryId,
      productId: label.productId,
      grade: label.grade,
      rationale:
        label.grade >= 2
          ? "黄金标准：商品与查询高度相关，可作为评分基准"
          : "黄金标准：商品与查询不相关，用于识别宽松判分",
    });
  }

  await db.insert(llmConfigs).values({
    id: DEMO_LLM_CONFIG_ID,
    projectId: DEMO_PROJECT_ID,
    name: "演示评分员 mini",
    provider: "openai_compatible",
    endpoint: "https://demo.invalid/v1",
    model: LLM_MODEL,
    apiKey: null,
    enabled: 1,
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    promptVersion: 1,
  });

  await db.insert(llmCalibrationRuns).values({
    id: "demo-cal-run-1",
    projectId: DEMO_PROJECT_ID,
    llmConfigId: DEMO_LLM_CONFIG_ID,
    status: "done",
    promptVersion: 1,
    model: LLM_MODEL,
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
  });

  for (let i = 0; i < picked.length; i++) {
    const expected = picked[i].grade;
    const correct = hashInt(`cal|${i}`) % 100 < 80;
    const llmGrade = correct ? expected : differ(expected);
    await db.insert(llmCalibrationItems).values({
      id: `demo-cal-item-${i + 1}`,
      runId: "demo-cal-run-1",
      goldenTaskId: `demo-gt-${i + 1}`,
      status: "done",
      attempts: 1,
      expectedGrade: expected,
      llmGrade,
      correct: correct ? 1 : 0,
      reason: LLM_REASONS[hashInt(`cal-r|${i}`) % LLM_REASONS.length],
    });
  }
}

async function seedRound2(db: DrizzleDb): Promise<void> {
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

  for (let p = 0; p < freshPairs.length; p++) {
    const pair = freshPairs[p];
    const queryText = QUERY_TEXT.get(pair.queryId)!;
    const pairKey = `${pair.queryId}|${pair.productId}`;
    const llmGrade = baseGrade(queryText, pair.productId);
    const humanAgrees = hashInt(`hl|${pairKey}`) % 100 < 80;
    const humanGrade = humanAgrees ? llmGrade : differ(llmGrade);
    const rater = DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const a1 = `demo-r2-a-${p}-1`;

    await db.batch([
      db.insert(judgments).values({
        id: `demo-r2-j-llm-${p}`,
        pairId: pair.id,
        assignmentId: null,
        source: "llm",
        grade: llmGrade,
        reason: LLM_REASONS[hashInt(`llm-r|${p}`) % LLM_REASONS.length],
        judgeId: null,
        llmConfigId: DEMO_LLM_CONFIG_ID,
      }),
      db.insert(llmJobs).values({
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
      db.insert(assignments).values({
        id: a1,
        pairId: pair.id,
        userId: rater,
        kind: "initial",
        seq: 1,
        status: "submitted",
        submittedAt: new Date(),
      }),
      db.insert(judgments).values({
        id: `demo-r2-j-human-${p}`,
        pairId: pair.id,
        assignmentId: a1,
        source: "human",
        grade: humanGrade,
        reason: reasonFor(humanGrade),
        judgeId: rater,
      }),
    ]);

    if (humanAgrees) {
      await resolvePairVotes(db, pair.id);
    } else {
      await arbitratePair(db, pair.id, pairKey, [a1], llmGrade, humanGrade, `demo-r2-arb-${p}`);
    }
  }

  await db
    .update(evalRounds)
    .set({ status: "done" })
    .where(eq(evalRounds.id, DEMO_ROUND_2_ID));
}

async function seedRound3(db: DrizzleDb): Promise<void> {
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

  for (let p = 0; p < roundPairs.length; p++) {
    const pair = roundPairs[p];
    const bucket = p % 3;
    if (bucket === 2) {
      continue; // untouched pending — claimable by the demo visitor
    }
    const queryText = QUERY_TEXT.get(pair.queryId)!;
    const raterA = DEMO_RATER_IDS[p % DEMO_RATER_IDS.length];
    const gradeA = baseGrade(queryText, pair.productId);
    const a1 = `demo-r3-a-${p}-1`;

    if (bucket === 0) {
      // Fully double-judged and agreed → finalized.
      const raterB = DEMO_RATER_IDS[(p + 1) % DEMO_RATER_IDS.length];
      const a2 = `demo-r3-a-${p}-2`;
      await db.batch([
        db.insert(assignments).values({
          id: a1,
          pairId: pair.id,
          userId: raterA,
          kind: "initial",
          seq: 1,
          status: "submitted",
          submittedAt: new Date(),
        }),
        db.insert(assignments).values({
          id: a2,
          pairId: pair.id,
          userId: raterB,
          kind: "initial",
          seq: 2,
          status: "submitted",
          submittedAt: new Date(),
        }),
        db.insert(judgments).values({
          id: `demo-r3-j-${p}-1`,
          pairId: pair.id,
          assignmentId: a1,
          source: "human",
          grade: gradeA,
          reason: reasonFor(gradeA),
          judgeId: raterA,
        }),
        db.insert(judgments).values({
          id: `demo-r3-j-${p}-2`,
          pairId: pair.id,
          assignmentId: a2,
          source: "human",
          grade: gradeA,
          reason: reasonFor(gradeA),
          judgeId: raterB,
        }),
      ]);
      await resolvePairVotes(db, pair.id);
    } else {
      // One vote in, waiting for the second rater.
      await db.batch([
        db.insert(assignments).values({
          id: a1,
          pairId: pair.id,
          userId: raterA,
          kind: "initial",
          seq: 1,
          status: "submitted",
          submittedAt: new Date(),
        }),
        db.insert(judgments).values({
          id: `demo-r3-j-${p}-1`,
          pairId: pair.id,
          assignmentId: a1,
          source: "human",
          grade: gradeA,
          reason: reasonFor(gradeA),
          judgeId: raterA,
        }),
      ]);
      await resolvePairVotes(db, pair.id); // flips the pair to rating
    }
  }

  await db
    .update(evalRounds)
    .set({ status: "rating" })
    .where(eq(evalRounds.id, DEMO_ROUND_3_ID));
}

export async function seedDemoRounds(db: DrizzleDb): Promise<void> {
  await seedRound1(db);
  await seedGoldenAndLlm(db);
  await seedRound2(db);
  await seedRound3(db);
}
