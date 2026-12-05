import { and, desc, eq, sql } from "drizzle-orm";
import type { Database, DrizzleDb } from "../db/database";
import { goldenResults, goldenTasks } from "../db/schema";

/**
 * Circuit breaker over a rater's in-task golden answers (M4), plus the
 * project qc_config parsing that feeds it and the golden mixing ratio.
 */

export type BreakerAction = "alert" | "suspend";

export interface BreakerConfig {
  consecutiveWrong: number;
  windowSize: number;
  minAccuracy: number;
  action: BreakerAction;
}

export interface LlmBreakerConfig {
  windowSize: number;
  maxOverturnRate: number;
  action: BreakerAction;
}

export interface QcConfig {
  goldenMixRatio: number;
  breaker: BreakerConfig;
  kappaThreshold: number;
  resampleRatio: number;
  llmBreaker: LlmBreakerConfig;
}

export const DEFAULT_GOLDEN_MIX_RATIO = 0.05;
export const DEFAULT_KAPPA_THRESHOLD = 0.6;
export const DEFAULT_RESAMPLE_RATIO = 0.1;
export const DEFAULT_BREAKER: BreakerConfig = {
  consecutiveWrong: 2,
  windowSize: 20,
  minAccuracy: 0.7,
  action: "alert",
};
export const DEFAULT_LLM_BREAKER: LlmBreakerConfig = {
  windowSize: 50,
  maxOverturnRate: 0.3,
  action: "alert",
};

/** Parses a project's qc_config JSON, falling back per field to the plan
 * defaults when the config is malformed or a value is out of range. */
export function parseQcConfig(raw: string): QcConfig {
  let goldenMixRatio = DEFAULT_GOLDEN_MIX_RATIO;
  let kappaThreshold = DEFAULT_KAPPA_THRESHOLD;
  let resampleRatio = DEFAULT_RESAMPLE_RATIO;
  const breaker: BreakerConfig = { ...DEFAULT_BREAKER };
  const llmBreaker: LlmBreakerConfig = { ...DEFAULT_LLM_BREAKER };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object") {
      const config = parsed as Record<string, unknown>;
      if (
        typeof config.goldenMixRatio === "number" &&
        config.goldenMixRatio >= 0 &&
        config.goldenMixRatio <= 1
      ) {
        goldenMixRatio = config.goldenMixRatio;
      }
      if (
        typeof config.kappaThreshold === "number" &&
        config.kappaThreshold >= 0 &&
        config.kappaThreshold <= 1
      ) {
        kappaThreshold = config.kappaThreshold;
      }
      if (
        typeof config.resampleRatio === "number" &&
        config.resampleRatio >= 0 &&
        config.resampleRatio <= 1
      ) {
        resampleRatio = config.resampleRatio;
      }
      const rawBreaker = config.breaker;
      if (rawBreaker !== null && typeof rawBreaker === "object") {
        const b = rawBreaker as Record<string, unknown>;
        if (
          typeof b.consecutiveWrong === "number" &&
          Number.isInteger(b.consecutiveWrong) &&
          b.consecutiveWrong > 0
        ) {
          breaker.consecutiveWrong = b.consecutiveWrong;
        }
        if (
          typeof b.windowSize === "number" &&
          Number.isInteger(b.windowSize) &&
          b.windowSize > 0
        ) {
          breaker.windowSize = b.windowSize;
        }
        if (
          typeof b.minAccuracy === "number" &&
          b.minAccuracy >= 0 &&
          b.minAccuracy <= 1
        ) {
          breaker.minAccuracy = b.minAccuracy;
        }
        if (b.action === "alert" || b.action === "suspend") {
          breaker.action = b.action;
        }
      }
      const rawLlmBreaker = config.llmBreaker;
      if (rawLlmBreaker !== null && typeof rawLlmBreaker === "object") {
        const b = rawLlmBreaker as Record<string, unknown>;
        if (
          typeof b.windowSize === "number" &&
          Number.isInteger(b.windowSize) &&
          b.windowSize > 0
        ) {
          llmBreaker.windowSize = b.windowSize;
        }
        if (
          typeof b.maxOverturnRate === "number" &&
          b.maxOverturnRate >= 0 &&
          b.maxOverturnRate <= 1
        ) {
          llmBreaker.maxOverturnRate = b.maxOverturnRate;
        }
        if (b.action === "alert" || b.action === "suspend") {
          llmBreaker.action = b.action;
        }
      }
    }
  } catch {
    // Malformed config: keep the defaults.
  }
  return { goldenMixRatio, breaker, kappaThreshold, resampleRatio, llmBreaker };
}

export interface ArbitrationVerdict {
  id: string;
  grade: number;
  createdAt: Date;
}

/** Latest arbitration judgment per pair, with the same created_at/id tiebreak
 * used by the performance report. */
export function latestArbitrationVerdicts(
  rows: ReadonlyArray<{
    id: string;
    pairId: string;
    source: string;
    grade: number;
    createdAt: Date;
  }>,
): Map<string, ArbitrationVerdict> {
  const latest = new Map<string, ArbitrationVerdict>();
  for (const row of rows) {
    if (row.source !== "arbitration") continue;
    const current = latest.get(row.pairId);
    const newer =
      !current ||
      row.createdAt.getTime() > current.createdAt.getTime() ||
      (row.createdAt.getTime() === current.createdAt.getTime() && row.id > current.id);
    if (newer) {
      latest.set(row.pairId, {
        id: row.id,
        grade: row.grade,
        createdAt: row.createdAt,
      });
    }
  }
  return latest;
}

export interface LlmOverturnVote {
  configId: string;
  pairId: string;
  grade: number;
  createdAt: Date;
}

export interface LlmOverturnSubject extends LlmOverturnVote {
  arbitration: ArbitrationVerdict;
}

/** Pair-denominated LLM overturn subjects: the first vote per (config, pair),
 * compared with that pair's latest arbitration verdict. This is the shared
 * performance-report/checkLlmBreaker 口径. */
export function collectLlmOverturnedSubjects(
  votes: readonly LlmOverturnVote[],
  latestArbitration: ReadonlyMap<string, ArbitrationVerdict>,
): LlmOverturnSubject[] {
  const subjectByConfigPair = new Map<string, LlmOverturnVote>();
  for (const vote of votes) {
    const key = `${vote.configId}\0${vote.pairId}`;
    if (!subjectByConfigPair.has(key)) subjectByConfigPair.set(key, vote);
  }
  const subjects: LlmOverturnSubject[] = [];
  for (const vote of subjectByConfigPair.values()) {
    const arbitration = latestArbitration.get(vote.pairId);
    if (arbitration) subjects.push({ ...vote, arbitration });
  }
  return subjects;
}

/** Evaluates the latest full window of arbitrated LLM votes. A partial window
 * still reports its counts but never triggers, matching the human window
 * breaker's minimum-sample rule. */
export async function checkLlmBreaker(
  db: Database,
  projectId: string,
  llmConfigId: string,
  config: LlmBreakerConfig,
): Promise<{ triggered: boolean; overturned: number; total: number }> {
  // The first CTE is also the arbitration scan boundary: only pairs with a
  // vote from this config can contribute a verdict. Window functions preserve
  // the performance report's first-vote/latest-verdict/created_at+id semantics
  // while SQL selects and aggregates just the requested recency window.
  const rows = await db.allSql<{ total: number; overturned: number }>(sql`
    WITH "first_votes" AS (
      SELECT "pair_id", "grade" FROM (
        SELECT "vote"."pair_id", "vote"."grade",
          ROW_NUMBER() OVER (
            PARTITION BY "vote"."pair_id"
            ORDER BY "vote"."created_at" ASC, "vote"."id" ASC
          ) AS "vote_order"
        FROM "judgments" AS "vote"
        INNER JOIN "pairs" ON "pairs"."id" = "vote"."pair_id"
        INNER JOIN "eval_rounds" ON "eval_rounds"."id" = "pairs"."round_id"
        WHERE "eval_rounds"."project_id" = ${projectId}
          AND "vote"."source" = 'llm'
          AND "vote"."llm_config_id" = ${llmConfigId}
      ) AS "ranked_votes"
      WHERE "vote_order" = 1
    ),
    "latest_arbitrations" AS (
      SELECT "pair_id", "grade", "created_at", "id" FROM (
        SELECT "arbitration"."pair_id", "arbitration"."grade",
          "arbitration"."created_at", "arbitration"."id",
          ROW_NUMBER() OVER (
            PARTITION BY "arbitration"."pair_id"
            ORDER BY "arbitration"."created_at" DESC, "arbitration"."id" DESC
          ) AS "arbitration_order"
        FROM "judgments" AS "arbitration"
        INNER JOIN "first_votes" ON "first_votes"."pair_id" = "arbitration"."pair_id"
        WHERE "arbitration"."source" = 'arbitration'
      ) AS "ranked_arbitrations"
      WHERE "arbitration_order" = 1
    ),
    "recent_subjects" AS (
      SELECT "first_votes"."grade" AS "vote_grade",
        "latest_arbitrations"."grade" AS "arbitration_grade",
        ROW_NUMBER() OVER (
          ORDER BY "latest_arbitrations"."created_at" DESC,
            "latest_arbitrations"."id" DESC
        ) AS "recency"
      FROM "first_votes"
      INNER JOIN "latest_arbitrations"
        ON "latest_arbitrations"."pair_id" = "first_votes"."pair_id"
    )
    SELECT COUNT(*) AS "total",
      COALESCE(SUM(CASE WHEN "arbitration_grade" <> "vote_grade" THEN 1 ELSE 0 END), 0) AS "overturned"
    FROM "recent_subjects"
    WHERE "recency" <= ${config.windowSize}
  `);
  const total = Number(rows[0]?.total ?? 0);
  const overturned = Number(rows[0]?.overturned ?? 0);
  return {
    triggered:
      total >= config.windowSize && overturned / config.windowSize >= config.maxOverturnRate,
    overturned,
    total,
  };
}

export type BreakerReason = "consecutive" | "window";

/**
 * Pure breaker rule evaluation at one point of a rater's in_task history.
 * `results` is ordered oldest → newest; the two rules are evaluated on the
 * window ENDING at `index` (inclusive):
 *
 * - 'consecutive': the latest `consecutiveWrong` results up to `index` are
 *   all wrong (requires at least that many results);
 * - 'window': with at least `windowSize` results up to `index`, the correct
 *   share of the latest `windowSize` drops below `minAccuracy` — the rule
 *   is not evaluated on a shorter history.
 *
 * 'consecutive' takes precedence when both rules fire. checkBreaker
 * evaluates this at the latest result; the QC endpoint replays it over
 * every index to derive the first trigger moment (alert events).
 */
export function breakerTriggerAt(
  results: ReadonlyArray<{ correct: number }>,
  config: BreakerConfig,
  index: number,
): BreakerReason | null {
  const available = index + 1;
  if (
    available >= config.consecutiveWrong &&
    results
      .slice(index - config.consecutiveWrong + 1, index + 1)
      .every((r) => r.correct === 0)
  ) {
    return "consecutive";
  }
  if (available >= config.windowSize) {
    const window = results.slice(index - config.windowSize + 1, index + 1);
    const correct = window.filter((r) => r.correct === 1).length;
    if (correct / config.windowSize < config.minAccuracy) {
      return "window";
    }
  }
  return null;
}

export interface BreakerVerdict {
  triggered: boolean;
  reason?: BreakerReason;
}

/**
 * Reads the rater's most recent context='in_task' golden_results of one
 * project and evaluates the breaker rules at the latest result via
 * breakerTriggerAt (see its doc for the two rules).
 *
 * Pure query logic: acting on the verdict (suspend the qualification, or
 * leave an alert for the QC endpoint to derive) is the caller's job.
 */
export async function checkBreaker(
  db: DrizzleDb,
  projectId: string,
  userId: string,
  config: BreakerConfig,
): Promise<BreakerVerdict> {
  const rows = await db
    .select({ correct: goldenResults.correct })
    .from(goldenResults)
    .innerJoin(goldenTasks, eq(goldenResults.goldenTaskId, goldenTasks.id))
    .where(
      and(
        eq(goldenResults.userId, userId),
        eq(goldenResults.context, "in_task"),
        eq(goldenTasks.projectId, projectId),
      ),
    )
    .orderBy(desc(goldenResults.createdAt), desc(goldenResults.id))
    .limit(Math.max(config.consecutiveWrong, config.windowSize));

  if (rows.length === 0) {
    return { triggered: false };
  }
  const oldestFirst = rows.reverse();
  const reason = breakerTriggerAt(oldestFirst, config, oldestFirst.length - 1);
  return reason ? { triggered: true, reason } : { triggered: false };
}
