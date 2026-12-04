import { and, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import {
  evalRounds,
  judgments,
  llmCascadeRoutings,
  pairs,
  projects,
} from "../db/schema";
import { parseRoundJudging } from "../llm/enqueue";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";

type Db = ReturnType<typeof createDb>;
type Round = typeof evalRounds.$inferSelect;
type RoutingTrigger = "confidence" | "slice" | "audit";

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Loads a round scoped to the caller's tenant; cross-tenant ids are
 * indistinguishable from missing rows (404), matching rounds.ts. */
async function findOwningRound(
  db: Db,
  roundId: string,
  tenantId: string,
): Promise<Round | null> {
  const rows = await db
    .select({ round: evalRounds })
    .from(evalRounds)
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(evalRounds.id, roundId), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0 ? rows[0].round : null;
}

/** Defensive trigger parsing: routing rows always write a JSON string array,
 * but a hand-edited row must never crash the report. */
function parseTriggers(raw: string | null): RoutingTrigger[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (t): t is RoutingTrigger =>
          t === "confidence" || t === "slice" || t === "audit",
      );
    }
  } catch {
    // fall through
  }
  return [];
}

/**
 * Cascade routing report (M9), PM/admin only.
 *
 * GET /api/rounds/:id/routing-report
 *
 * Counts are derived from the round's llm_cascade_routings rows — the durable
 * per-pair decision record:
 * - single_vote: rows decided 'finalize_single' (including escalations
 *   downgraded because the secondary config was unavailable);
 * - two_vote: rows decided 'escalate' (pairs routed to a second vote);
 * - escalated: rows whose trigger list is non-empty, i.e. every routing
 *   decision that actually fired a trigger (the downgraded rows included);
 * - triggers: how many rows carry each trigger (a row may carry several);
 * - secondary_unavailable: rows carrying that downgrade note.
 *
 * second_vote_agreement_rate covers escalated pairs that hold two LLM votes;
 * audit_disagreement_rate covers the same pairs whose trigger list includes
 * 'audit' (the unbiased estimate of the single-vote error rate). Both are
 * null when no pair qualifies. token_savings is the single-vote finalization
 * share of the round, null when the round has no pairs.
 *
 * Non-cascade rounds answer 404 `not_cascade_round`: this is a management
 * view of cascade routing, not a generic round report.
 */
app.get(
  "/rounds/:id/routing-report",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = createDb(c.env);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const round = await findOwningRound(db, roundId, tenantId);
    if (!round) {
      return c.json({ error: "not_found" }, 404);
    }
    const judging = parseRoundJudging(round.config);
    if (judging.mode !== "llm_cascade") {
      return c.json({ error: "not_cascade_round" }, 404);
    }

    const [pairCountRows, routingRows, voteRows] = await Promise.all([
      db
        .select({ n: count() })
        .from(pairs)
        .where(eq(pairs.roundId, roundId)),
      db
        .select({
          pairId: llmCascadeRoutings.pairId,
          decision: llmCascadeRoutings.decision,
          triggers: llmCascadeRoutings.triggers,
          note: llmCascadeRoutings.note,
        })
        .from(llmCascadeRoutings)
        .where(eq(llmCascadeRoutings.roundId, roundId)),
      db
        .select({ pairId: judgments.pairId, grade: judgments.grade })
        .from(judgments)
        .innerJoin(pairs, eq(judgments.pairId, pairs.id))
        .where(and(eq(pairs.roundId, roundId), eq(judgments.source, "llm")))
        .orderBy(judgments.createdAt, judgments.id),
    ]);

    let singleVote = 0;
    let twoVote = 0;
    let escalated = 0;
    let secondaryUnavailable = 0;
    const triggerCounts = { confidence: 0, slice: 0, audit: 0 };
    const escalatedPairIds = new Set<string>();
    const auditPairIds = new Set<string>();

    for (const row of routingRows) {
      if (row.decision === "finalize_single") {
        singleVote++;
      } else {
        twoVote++;
      }
      // An escalate decision always carries triggers by construction; the
      // non-empty check also includes downgraded finalize_single rows.
      const triggers = parseTriggers(row.triggers);
      if (triggers.length > 0) {
        escalated++;
      }
      for (const trigger of triggers) {
        triggerCounts[trigger]++;
      }
      if (row.decision === "escalate") {
        escalatedPairIds.add(row.pairId);
        if (triggers.includes("audit")) {
          auditPairIds.add(row.pairId);
        }
      }
      if (row.note === "secondary_unavailable") {
        secondaryUnavailable++;
      }
    }

    // First two votes per pair (the normal flow writes exactly two).
    const gradesByPair = new Map<string, number[]>();
    for (const vote of voteRows) {
      const grades = gradesByPair.get(vote.pairId);
      if (grades) {
        if (grades.length < 2) grades.push(vote.grade);
      } else {
        gradesByPair.set(vote.pairId, [vote.grade]);
      }
    }

    let secondVotePairs = 0;
    let secondVoteAgreed = 0;
    let auditPairs = 0;
    let auditDisagreed = 0;
    for (const [pairId, grades] of gradesByPair) {
      if (grades.length < 2 || !escalatedPairIds.has(pairId)) continue;
      const [first, second] = grades;
      secondVotePairs++;
      if (first === second) {
        secondVoteAgreed++;
      }
      if (auditPairIds.has(pairId)) {
        auditPairs++;
        if (first !== second) {
          auditDisagreed++;
        }
      }
    }

    const totalPairs = pairCountRows[0]?.n ?? 0;
    return c.json({
      mode: judging.mode,
      total_pairs: totalPairs,
      single_vote: singleVote,
      two_vote: twoVote,
      escalated,
      triggers: triggerCounts,
      second_vote_agreement_rate:
        secondVotePairs === 0 ? null : secondVoteAgreed / secondVotePairs,
      audit_disagreement_rate:
        auditPairs === 0 ? null : auditDisagreed / auditPairs,
      secondary_unavailable: secondaryUnavailable,
      token_savings: totalPairs === 0 ? null : singleVote / totalPairs,
    });
  },
);

export default app;
