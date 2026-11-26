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
}

export const DEFAULT_GOLDEN_MIX_RATIO = 0.05;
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
  return { goldenMixRatio, breaker };
}

export type BreakerReason = "consecutive" | "window";

export interface BreakerVerdict {
  triggered: boolean;
  reason?: BreakerReason;
}

/**
 * Reads the rater's most recent context='in_task' golden_results of one
 * project, newest first, and evaluates the two breaker rules:
 *
 * - 'consecutive': the latest `consecutiveWrong` results are all wrong
 *   (requires at least that many results);
 * - 'window': with at least `windowSize` results, the correct share of the
 *   latest `windowSize` drops below `minAccuracy` — the rule is not
 *   evaluated on a shorter history.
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

  if (
    rows.length >= config.consecutiveWrong &&
    rows.slice(0, config.consecutiveWrong).every((r) => r.correct === 0)
  ) {
    return { triggered: true, reason: "consecutive" };
  }

  if (rows.length >= config.windowSize) {
    const window = rows.slice(0, config.windowSize);
    const correct = window.filter((r) => r.correct === 1).length;
    if (correct / config.windowSize < config.minAccuracy) {
      return { triggered: true, reason: "window" };
    }
  }

  return { triggered: false };
}
