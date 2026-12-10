import { and, count, eq } from "drizzle-orm";
import type { Database } from "../db/database";
import {
  assignments,
  evalRounds,
  goldenResults,
  goldenTasks,
  llmCascadeRoutings,
  llmConfigs,
  pairs,
} from "../db/schema";
import { parseRoundJudging } from "../llm/enqueue";
import { doubleJudgedGradePairs } from "../routes/qc";

type Db = Database;
type Round = typeof evalRounds.$inferSelect;

export interface DashboardHealth {
  agreement: {
    rate: number | null;
    agreed: number;
    judged: number;
  };
  golden: {
    accuracy: number | null;
    correct: number;
    served: number;
  };
  routing: {
    total: number;
    escalated: number;
    rate: number | null;
    token_savings: number | null;
  } | null;
}

export interface DashboardLlmConfig {
  id: string;
  name: string;
  enabled: boolean;
}

export async function listProjectLlmConfigs(
  db: Db,
  projectId: string,
): Promise<DashboardLlmConfig[]> {
  const rows = await db
    .select({ id: llmConfigs.id, name: llmConfigs.name, enabled: llmConfigs.enabled })
    .from(llmConfigs)
    .where(eq(llmConfigs.projectId, projectId));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
  }));
}

/** Dashboard health signals: the small set of numbers the first screen needs,
 *  without loading the full metrics/QC/routing reports. */
export async function computeDashboardHealth(
  db: Db,
  round: Round,
): Promise<DashboardHealth> {
  const [gradePairs, goldenRows, routing] = await Promise.all([
    doubleJudgedGradePairs(db, round.id),
    db
      .select({ correct: goldenResults.correct })
      .from(goldenResults)
      .innerJoin(goldenTasks, eq(goldenResults.goldenTaskId, goldenTasks.id))
      .innerJoin(assignments, eq(goldenResults.assignmentId, assignments.id))
      .where(
        and(
          eq(goldenTasks.projectId, round.projectId),
          eq(goldenResults.context, "in_task"),
          eq(assignments.roundId, round.id),
        ),
      ),
    routingSummary(db, round),
  ]);

  const judged = gradePairs.length;
  const agreed = gradePairs.filter(([a, b]) => a === b).length;
  const served = goldenRows.length;
  const correct = goldenRows.filter((row) => row.correct === 1).length;

  return {
    agreement: {
      rate: judged === 0 ? null : agreed / judged,
      agreed,
      judged,
    },
    golden: {
      accuracy: served === 0 ? null : correct / served,
      correct,
      served,
    },
    routing,
  };
}

async function routingSummary(
  db: Db,
  round: Round,
): Promise<DashboardHealth["routing"]> {
  if (parseRoundJudging(round.config).mode !== "llm_cascade") return null;

  const [pairCountRows, routingRows] = await Promise.all([
    db.select({ n: count() }).from(pairs).where(eq(pairs.roundId, round.id)),
    db
      .select({
        decision: llmCascadeRoutings.decision,
        triggers: llmCascadeRoutings.triggers,
      })
      .from(llmCascadeRoutings)
      .where(eq(llmCascadeRoutings.roundId, round.id)),
  ]);

  let singleVote = 0;
  let escalated = 0;
  for (const row of routingRows) {
    if (row.decision === "finalize_single") singleVote++;
    if (hasTrigger(row.triggers)) escalated++;
  }

  const total = pairCountRows[0]?.n ?? 0;
  return {
    total,
    escalated,
    rate: total === 0 ? null : escalated / total,
    token_savings: total === 0 ? null : singleVote / total,
  };
}

function hasTrigger(raw: string | null): boolean {
  if (raw === null) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}
