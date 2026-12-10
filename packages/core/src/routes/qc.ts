import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Database } from "../db/database";
import {
  assignments,
  auditLogs,
  evalRounds,
  goldenResults,
  goldenTasks,
  judgments,
  llmCascadeRoutings,
  pairs,
  projects,
  raterQualifications,
  users,
} from "../db/schema";
import {
  breakerTriggerAt,
  parseQcConfig,
  type BreakerConfig,
} from "../judging/breaker";
import { cohensKappa } from "../judging/kappa";
import { parseRoundJudging } from "../llm/enqueue";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = Database;
type Round = typeof evalRounds.$inferSelect;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Loads a round with its project's qc_config, scoped to the caller's
 * tenant; cross-tenant ids are indistinguishable from missing rows (404),
 * matching rounds.ts. */
async function findOwningRound(
  db: Db,
  roundId: string,
  tenantId: string,
): Promise<{ round: Round; qcConfig: string } | null> {
  const rows = await db
    .select({ round: evalRounds, qcConfig: projects.qcConfig })
    .from(evalRounds)
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(evalRounds.id, roundId), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Grade pairs of the round's double-judged pairs: pairs with two human
 * judgments written through kind='initial' assignments. Resample judgments
 * (source='resample') and judgments on non-initial assignments never count.
 * Each pair contributes its two judgments ordered by assignment seq (first
 * rater, second rater) — created_at has second precision, so ordering by
 * time alone could swap the two raters per pair and corrupt the per-rater
 * marginals kappa relies on. (The dispatch cap is two initial assignments
 * per pair, so there are never more.)
 */
export async function doubleJudgedGradePairs(
  db: Db,
  roundId: string,
): Promise<Array<[number, number]>> {
  const rows = await db
    .select({ pairId: judgments.pairId, grade: judgments.grade })
    .from(judgments)
    .innerJoin(assignments, eq(judgments.assignmentId, assignments.id))
    .innerJoin(pairs, eq(judgments.pairId, pairs.id))
    .where(
      and(
        eq(pairs.roundId, roundId),
        eq(assignments.kind, "initial"),
        eq(judgments.source, "human"),
      ),
    )
    .orderBy(asc(assignments.seq), asc(judgments.createdAt), asc(judgments.id));

  const gradesByPair = new Map<string, number[]>();
  for (const row of rows) {
    const list = gradesByPair.get(row.pairId);
    if (list) {
      list.push(row.grade);
    } else {
      gradesByPair.set(row.pairId, [row.grade]);
    }
  }
  const out: Array<[number, number]> = [];
  for (const grades of gradesByPair.values()) {
    if (grades.length >= 2) {
      out.push([grades[0], grades[1]]);
    }
  }
  return out;
}

/**
 * LLM ballots of the round's pairs: pairs with two source='llm' judgments,
 * ordered by created_at/id (there is no assignment to order LLM votes by).
 * Complies with the same two-vote contract as the human helper; a pair with
 * a single LLM vote (single-vote cascade finalization) never counts.
 */
export async function llmGradePairs(
  db: Db,
  roundId: string,
): Promise<Array<[number, number]>> {
  const rows = await db
    .select({ pairId: judgments.pairId, grade: judgments.grade })
    .from(judgments)
    .innerJoin(pairs, eq(judgments.pairId, pairs.id))
    .where(and(eq(pairs.roundId, roundId), eq(judgments.source, "llm")))
    .orderBy(asc(judgments.createdAt), asc(judgments.id));

  const gradesByPair = new Map<string, number[]>();
  for (const row of rows) {
    const list = gradesByPair.get(row.pairId);
    if (list) {
      list.push(row.grade);
    } else {
      gradesByPair.set(row.pairId, [row.grade]);
    }
  }
  const out: Array<[number, number]> = [];
  for (const grades of gradesByPair.values()) {
    if (grades.length >= 2) {
      out.push([grades[0], grades[1]]);
    }
  }
  return out;
}

/** Cascade pair counts from the durable routing rows: single-vote decisions
 * (including secondary-unavailable downgrades) vs. pairs routed to a second
 * vote. */
async function cascadeVoteCounts(
  db: Db,
  roundId: string,
): Promise<{ singleVote: number; twoVote: number }> {
  const rows = await db
    .select({ decision: llmCascadeRoutings.decision })
    .from(llmCascadeRoutings)
    .where(eq(llmCascadeRoutings.roundId, roundId));
  let singleVote = 0;
  let twoVote = 0;
  for (const row of rows) {
    if (row.decision === "finalize_single") {
      singleVote++;
    } else {
      twoVote++;
    }
  }
  return { singleVote, twoVote };
}

interface SuspendedRow {
  userId: string;
  name: string;
  suspendReason: string | null;
  suspendedAt: Date | null;
}

interface AlertEntry {
  user_id: string;
  reason: string;
  at: Date | null;
}

/**
 * Derives breaker alert events for one project. The breaker writes nothing
 * in 'alert' mode, so trigger events are reconstructed from data: every
 * user with context='in_task' golden_results in the project is replayed
 * oldest → newest through breakerTriggerAt (the same rule evaluation
 * checkBreaker uses), and the first index that fires yields
 * { reason, at = that golden_result's created_at }.
 *
 * Suspended raters are always listed — even if a config change since the
 * suspension makes the replay miss — with the recorded suspend_reason and,
 * when the replay found no trigger, the suspension time.
 *
 * Sorted by trigger time ascending (entries without a time last).
 */
async function deriveAlerts(
  db: Db,
  projectId: string,
  breaker: BreakerConfig,
  suspended: SuspendedRow[],
): Promise<AlertEntry[]> {
  const rows = await db
    .select({
      userId: goldenResults.userId,
      correct: goldenResults.correct,
      createdAt: goldenResults.createdAt,
    })
    .from(goldenResults)
    .innerJoin(goldenTasks, eq(goldenResults.goldenTaskId, goldenTasks.id))
    .where(
      and(
        eq(goldenTasks.projectId, projectId),
        eq(goldenResults.context, "in_task"),
      ),
    )
    .orderBy(asc(goldenResults.createdAt), asc(goldenResults.id));

  const historyByUser = new Map<string, Array<{ correct: number; createdAt: Date }>>();
  for (const row of rows) {
    const list = historyByUser.get(row.userId);
    if (list) {
      list.push(row);
    } else {
      historyByUser.set(row.userId, [row]);
    }
  }

  const alerts = new Map<string, AlertEntry>();
  for (const [userId, history] of historyByUser) {
    for (let i = 0; i < history.length; i++) {
      const reason = breakerTriggerAt(history, breaker, i);
      if (reason !== null) {
        alerts.set(userId, { user_id: userId, reason, at: history[i].createdAt });
        break;
      }
    }
  }

  for (const row of suspended) {
    const replayed = alerts.get(row.userId);
    alerts.set(row.userId, {
      user_id: row.userId,
      reason: row.suspendReason ?? replayed?.reason ?? "unknown",
      at: replayed?.at ?? row.suspendedAt,
    });
  }

  return [...alerts.values()].sort((a, b) => {
    const ta = a.at === null ? Number.POSITIVE_INFINITY : a.at.getTime();
    const tb = b.at === null ? Number.POSITIVE_INFINITY : b.at.getTime();
    if (ta !== tb) {
      return ta - tb;
    }
    return a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0;
  });
}

function llmBreakerEvent(row: typeof auditLogs.$inferSelect) {
  let detail: Record<string, unknown> = {};
  try {
    const parsed: unknown = row.detail === null ? {} : JSON.parse(row.detail);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      detail = parsed as Record<string, unknown>;
    }
  } catch {
    // Malformed historical telemetry does not invalidate the QC report.
  }
  return {
    id: row.id,
    config_id: row.entityId,
    action: row.action === "llm_breaker.suspend" ? "suspend" : "alert",
    at: row.createdAt.toISOString(),
    overturned: typeof detail.overturned === "number" ? detail.overturned : null,
    total: typeof detail.total === "number" ? detail.total : null,
  };
}

/**
 * Round-level QC report (M4), PM/admin only.
 *
 * GET /api/rounds/:id/qc
 *
 * - totalJudged / agreed / agreementRate: pairs of this round with two
 *   human judgments via kind='initial' assignments; a pair agrees when the
 *   two grades match. agreementRate is null when no pair is double-judged.
 * - kappa: Cohen's Kappa over those grade pairs (null below 5 pairs or
 *   when undefined); kappaThresholdBreached when kappa is non-null and
 *   below the project's qc_config.kappaThreshold (default 0.6).
 * - golden: context='in_task' golden_results whose assignment carries this
 *   round_id. Dispatch persists that attribution before the answer exists;
 *   exam and unattributed golden work (round_id null) never enter a report.
 *   Accuracy is null when nothing was served.
 * - suspendedRaters: the project's suspended rater_qualifications rows.
 * - alerts: derived breaker trigger events (see deriveAlerts).
 * - llm: LLM-LLM agreement/κ over pairs holding two source='llm' votes
 *   (null when no pair qualifies); the human metrics above are untouched.
 * - llmBreakerEvents: latest 20 project alert/suspend audit events.
 * - cascade: single/two-vote pair counts from llm_cascade_routings for an
 *   llm_cascade round (null for every other mode).
 */
app.get(
  "/rounds/:id/qc",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    const { round } = found;
    const qc = parseQcConfig(found.qcConfig);

    const gradePairs = await doubleJudgedGradePairs(db, roundId);
    const totalJudged = gradePairs.length;
    const agreed = gradePairs.filter(([a, b]) => a === b).length;
    const agreementRate = totalJudged === 0 ? null : agreed / totalJudged;
    const kappa = cohensKappa(gradePairs);
    const kappaThresholdBreached =
      kappa !== null && kappa < qc.kappaThreshold;

    const goldenRows = await db
      .select({ correct: goldenResults.correct })
      .from(goldenResults)
      .innerJoin(goldenTasks, eq(goldenResults.goldenTaskId, goldenTasks.id))
      .innerJoin(assignments, eq(goldenResults.assignmentId, assignments.id))
      .where(
        and(
          eq(goldenTasks.projectId, round.projectId),
          eq(goldenResults.context, "in_task"),
          eq(assignments.roundId, roundId),
        ),
      );
    const served = goldenRows.length;
    const correct = goldenRows.filter((r) => r.correct === 1).length;
    const accuracy = served === 0 ? null : correct / served;

    const suspendedRows = await db
      .select({
        userId: raterQualifications.userId,
        name: users.name,
        suspendReason: raterQualifications.suspendReason,
        suspendedAt: raterQualifications.suspendedAt,
      })
      .from(raterQualifications)
      .innerJoin(users, eq(raterQualifications.userId, users.id))
      .where(
        and(
          eq(raterQualifications.projectId, round.projectId),
          eq(raterQualifications.status, "suspended"),
        ),
      )
      .orderBy(asc(users.name), asc(raterQualifications.userId));
    const suspendedRaters = suspendedRows.map((r) => ({
      user_id: r.userId,
      name: r.name,
      reason: r.suspendReason,
    }));
    const alerts = await deriveAlerts(db, round.projectId, qc.breaker, suspendedRows);
    const llmBreakerRows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.projectId, round.projectId),
          inArray(auditLogs.action, ["llm_breaker.alert", "llm_breaker.suspend"]),
        ),
      )
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(20);

    const llmGradePairsForRound = await llmGradePairs(db, roundId);
    const llm =
      llmGradePairsForRound.length === 0
        ? null
        : {
            pairs: llmGradePairsForRound.length,
            agreed: llmGradePairsForRound.filter(([a, b]) => a === b).length,
            agreementRate:
              llmGradePairsForRound.filter(([a, b]) => a === b).length /
              llmGradePairsForRound.length,
            kappa: cohensKappa(llmGradePairsForRound),
          };
    const cascade =
      parseRoundJudging(round.config).mode === "llm_cascade"
        ? await cascadeVoteCounts(db, roundId)
        : null;

    return c.json({
      totalJudged,
      agreed,
      agreementRate,
      kappa,
      kappaThresholdBreached,
      golden: { served, correct, accuracy },
      suspendedRaters,
      alerts,
      llm,
      llmBreakerEvents: llmBreakerRows.map(llmBreakerEvent),
      cascade,
    });
  },
);

export default app;
