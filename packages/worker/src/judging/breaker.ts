import { and, desc, eq } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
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

export interface QcConfig {
  goldenMixRatio: number;
  breaker: BreakerConfig;
  kappaThreshold: number;
  resampleRatio: number;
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

/** Parses a project's qc_config JSON, falling back per field to the plan
 * defaults when the config is malformed or a value is out of range. */
export function parseQcConfig(raw: string): QcConfig {
  let goldenMixRatio = DEFAULT_GOLDEN_MIX_RATIO;
  let kappaThreshold = DEFAULT_KAPPA_THRESHOLD;
  let resampleRatio = DEFAULT_RESAMPLE_RATIO;
  const breaker: BreakerConfig = { ...DEFAULT_BREAKER };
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
    }
  } catch {
    // Malformed config: keep the defaults.
  }
  return { goldenMixRatio, breaker, kappaThreshold, resampleRatio };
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
