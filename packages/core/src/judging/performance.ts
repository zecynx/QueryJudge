import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import type { QueryDb } from "../db/database";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldenResults,
  goldenTasks,
  judgments,
  llmConfigs,
  memberships,
  pairs,
  projects,
  raterQualifications,
  resampleRecords,
  users,
} from "../db/schema";
import {
  collectLlmOverturnedSubjects,
  latestArbitrationVerdicts,
} from "./breaker";
import { resolvePairFinal, type JudgmentRow } from "./metrics";

/**
 * Performance report (M8, §6.4): real-time three-perspective computation
 * over a project's judging data — no cache table, following the M5 metrics
 * precedent.
 *
 * Filter semantics (locked by test/performance.test.ts):
 *
 * - `from`/`to` (unix seconds, inclusive) apply to each row's OWN event
 *   timestamp: judgments.created_at for vote-dimension metrics, assignments.
 *   submitted_at for completed/daily_avg, golden_results.created_at for
 *   golden_accuracy, arbitrations.created_at for arbitrator rows.
 * - Pair-level derived state is NOT time-filtered: a subject vote inside
 *   the window pulls in its pair's full state (the other vote, the
 *   arbitration ruling, the latest resample record, the final-grade
 *   resolution) even when those rows fall outside the window.
 * - `roundId` restricts every pair-bound row to pairs of that round
 *   (golden results via the assignment's round attribution).
 *
 * Metric definitions (denominator 0 → null, never NaN/0):
 *
 * - rater completed: submitted initial+resample assignments; daily_avg =
 *   completed / distinct UTC calendar days of those submissions (null when
 *   0 days — the 0-divisor guard).
 * - agreement_rate: the rater's initial (source='human') votes on pairs
 *   with exactly two human votes; numerator = the two grades match.
 *   human_llm pairs (one human vote) never enter the denominator.
 * - overturned_rate: the rater's initial votes on pairs with an
 *   arbitration judgment; numerator = latest arbitration grade ≠ the
 *   rater's grade (both disagreeing raters can be overturned at once).
 * - resample_overturned_rate: the rater's initial votes on FINALIZED pairs
 *   with a resample record; numerator = latest record overturned=1.
 * - golden_accuracy: mean of golden_results.correct.
 * - arbitrator arbitrated: arbitrations rows; upheld_rate: distinct
 *   arbitrated pairs with a resample record → numerator = record
 *   overturned=0 (no finalized-status requirement — a pair awaiting
 *   re-arbitration still counts).
 * - llm judged: source='llm' votes per config; overturned_rate mirrors the
 *   rater metric; final_agreement_rate: the config's votes on finalized
 *   pairs → numerator = vote grade == the pair's final grade, resolved via
 *   the shared resolvePairFinal helper (same code path as
 *   resolveRoundGrades — never a second derivation).
 *
 * Resample records are deduplicated latest-per-pair (created_at desc, id
 * tiebreak) and round-matched (record.round_id == pair.round_id), the same
 * rule the drill-down endpoint applies; the M4 duplicate-record backlog
 * item is worked around here, not fixed.
 *
 * Report membership: raters = the project's rater_qualifications roster
 * (any status, including suspended/idle) ∪ any user with in-scope rater
 * activity; arbitrators = the tenant's arbitrator memberships ∪ users with
 * in-scope arbitrations; llm_judges = every llm_config of the project.
 * Membership ignores from/to (the window zeroes metrics, not rows).
 *
 * Scale: every query is JOIN-scoped by project/round, so no pair-id IN-list
 * is ever materialized and D1's 100-bound-variable cap cannot be hit
 * (the PAIR_ID_CHUNK_SIZE convention is unnecessary here by construction);
 * only the users name lookup chunks its IN-list.
 */

export interface PerformanceFilter {
  from?: number;
  to?: number;
  roundId?: string;
  includeCounts?: boolean;
}

export interface RateCount {
  num: number;
  den: number;
}

export interface RaterPerformanceCounts {
  active_days: number;
  agreement: RateCount;
  overturned: RateCount;
  resample_overturned: RateCount;
  golden: RateCount;
}

export interface RaterPerformance {
  user_id: string;
  name: string;
  completed: number;
  daily_avg: number | null;
  agreement_rate: number | null;
  overturned_rate: number | null;
  resample_overturned_rate: number | null;
  golden_accuracy: number | null;
  counts?: RaterPerformanceCounts;
}

export interface ArbitratorPerformanceCounts {
  upheld: RateCount;
}

export interface ArbitratorPerformance {
  user_id: string;
  name: string;
  arbitrated: number;
  upheld_rate: number | null;
  counts?: ArbitratorPerformanceCounts;
}

export interface LlmJudgePerformanceCounts {
  overturned: RateCount;
  final_agreement: RateCount;
}

export interface LlmJudgePerformance {
  llm_config_id: string;
  name: string;
  model: string;
  judged: number;
  overturned_rate: number | null;
  final_agreement_rate: number | null;
  counts?: LlmJudgePerformanceCounts;
}

export interface PerformanceReport {
  raters: RaterPerformance[];
  arbitrators: ArbitratorPerformance[];
  llm_judges: LlmJudgePerformance[];
}

// User-id IN-list chunks stay well under D1's 100-bound-variable cap —
// same convention as golden.ts/invalidations.ts/metrics.ts.
const USER_ID_CHUNK_SIZE = 90;

/** Runs `query` once per USER_ID_CHUNK_SIZE chunk of `ids` and returns the
 * concatenated rows; an empty list runs zero queries. */
async function chunkedByUserIds<Row>(
  ids: string[],
  query: (chunk: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += USER_ID_CHUNK_SIZE) {
    rows.push(...(await query(ids.slice(i, i + USER_ID_CHUNK_SIZE))));
  }
  return rows;
}

/** Latest-first ordering: created_at desc, id desc as deterministic
 * tiebreak — the same convention resolveRoundGrades uses. */
function byRecency(
  a: { id: string; createdAt: Date },
  b: { id: string; createdAt: Date },
): number {
  const t = b.createdAt.getTime() - a.createdAt.getTime();
  return t !== 0 ? t : b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
}

function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

/** UTC calendar day key (YYYY-MM-DD) for distinct-active-day counting. */
function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function computePerformance(
  db: QueryDb,
  projectId: string,
  filter: PerformanceFilter,
): Promise<PerformanceReport> {
  const fromDate = filter.from !== undefined ? new Date(filter.from * 1000) : null;
  const toDate = filter.to !== undefined ? new Date(filter.to * 1000) : null;
  const inRange = (d: Date): boolean =>
    (fromDate === null || d.getTime() >= fromDate.getTime()) &&
    (toDate === null || d.getTime() <= toDate.getTime());

  // The route has already verified the project belongs to the caller's
  // tenant; the tenant id is needed here only for the arbitrator roster.
  const projectRows = await db
    .select({ tenantId: projects.tenantId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  const tenantId = projectRows[0]?.tenantId;
  if (!tenantId) {
    return { raters: [], arbitrators: [], llm_judges: [] };
  }

  const roundCondition = filter.roundId ? eq(pairs.roundId, filter.roundId) : undefined;

  // --- Scope: the project's (optionally round-filtered) pairs -------------
  const pairRows = await db
    .select({ id: pairs.id, roundId: pairs.roundId, status: pairs.status })
    .from(pairs)
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(and(eq(evalRounds.projectId, projectId), roundCondition));
  const pairById = new Map(pairRows.map((p) => [p.id, p]));

  // --- Votes and rulings on in-scope pairs (audit-only resample excluded) --
  const judgmentRows = await db
    .select({
      id: judgments.id,
      pairId: judgments.pairId,
      source: judgments.source,
      grade: judgments.grade,
      judgeId: judgments.judgeId,
      llmConfigId: judgments.llmConfigId,
      createdAt: judgments.createdAt,
    })
    .from(judgments)
    .innerJoin(pairs, eq(judgments.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(
      and(
        eq(evalRounds.projectId, projectId),
        roundCondition,
        ne(judgments.source, "resample"),
      ),
    );

  const judgmentsByPair = new Map<string, JudgmentRow[]>();
  const humanVotes: { judgeId: string; pairId: string; grade: number; createdAt: Date }[] = [];
  const llmVotes: { configId: string; pairId: string; grade: number; createdAt: Date }[] = [];
  const humanGradesByPair = new Map<string, number[]>();
  const latestArbitration = latestArbitrationVerdicts(judgmentRows);
  for (const row of judgmentRows) {
    const list = judgmentsByPair.get(row.pairId);
    const judgmentRow: JudgmentRow = {
      id: row.id,
      source: row.source,
      grade: row.grade,
      createdAt: row.createdAt,
    };
    if (list) list.push(judgmentRow);
    else judgmentsByPair.set(row.pairId, [judgmentRow]);

    if (row.source === "human" && row.judgeId !== null) {
      humanVotes.push({
        judgeId: row.judgeId,
        pairId: row.pairId,
        grade: row.grade,
        createdAt: row.createdAt,
      });
      const grades = humanGradesByPair.get(row.pairId);
      if (grades) grades.push(row.grade);
      else humanGradesByPair.set(row.pairId, [row.grade]);
    } else if (row.source === "llm" && row.llmConfigId !== null) {
      llmVotes.push({
        configId: row.llmConfigId,
        pairId: row.pairId,
        grade: row.grade,
        createdAt: row.createdAt,
      });
    }
  }

  // --- Submitted initial/resample assignments (completed + active days) ---
  const assignmentRows = await db
    .select({
      userId: assignments.userId,
      submittedAt: assignments.submittedAt,
    })
    .from(assignments)
    .innerJoin(pairs, eq(assignments.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(
      and(
        eq(evalRounds.projectId, projectId),
        roundCondition,
        inArray(assignments.kind, ["initial", "resample"]),
        eq(assignments.status, "submitted"),
      ),
    );

  // --- Golden results (round attribution via the assignment) --------------
  const goldenRows = await db
    .select({
      userId: goldenResults.userId,
      correct: goldenResults.correct,
      createdAt: goldenResults.createdAt,
    })
    .from(goldenResults)
    .innerJoin(goldenTasks, eq(goldenResults.goldenTaskId, goldenTasks.id))
    .leftJoin(assignments, eq(goldenResults.assignmentId, assignments.id))
    .where(
      and(
        eq(goldenTasks.projectId, projectId),
        filter.roundId ? eq(assignments.roundId, filter.roundId) : undefined,
      ),
    );

  // --- Arbitrations on in-scope pairs --------------------------------------
  const arbitrationRows = await db
    .select({
      arbitratorId: arbitrations.arbitratorId,
      pairId: arbitrations.pairId,
      createdAt: arbitrations.createdAt,
    })
    .from(arbitrations)
    .innerJoin(pairs, eq(arbitrations.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(and(eq(evalRounds.projectId, projectId), roundCondition));

  // --- Resample records: round-matched, deduplicated latest-per-pair -------
  const resampleRows = await db
    .select({
      id: resampleRecords.id,
      pairId: resampleRecords.pairId,
      recordRoundId: resampleRecords.roundId,
      overturned: resampleRecords.overturned,
      createdAt: resampleRecords.createdAt,
    })
    .from(resampleRecords)
    .innerJoin(pairs, eq(resampleRecords.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(and(eq(evalRounds.projectId, projectId), roundCondition));
  const latestResample = new Map<string, { overturned: number }>();
  {
    const sorted = [...resampleRows].sort(byRecency);
    for (const row of sorted) {
      // Round-match guard (same rule as the drill-down endpoint): a record
      // only describes the pair's own round.
      if (row.recordRoundId !== pairById.get(row.pairId)?.roundId) continue;
      if (!latestResample.has(row.pairId)) {
        latestResample.set(row.pairId, { overturned: row.overturned });
      }
    }
  }

  // --- Rosters --------------------------------------------------------------
  const raterRoster = await db
    .select({ userId: raterQualifications.userId })
    .from(raterQualifications)
    .where(eq(raterQualifications.projectId, projectId));
  const arbitratorRoster = await db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        eq(memberships.role, "arbitrator"),
        isNull(memberships.projectId),
      ),
    );
  const configRows = await db
    .select({ id: llmConfigs.id, name: llmConfigs.name, model: llmConfigs.model })
    .from(llmConfigs)
    .where(eq(llmConfigs.projectId, projectId));

  // --- Report membership: roster ∪ in-scope activity (time-independent) -----
  const raterIds = new Set<string>(raterRoster.map((r) => r.userId));
  for (const v of humanVotes) raterIds.add(v.judgeId);
  for (const a of assignmentRows) raterIds.add(a.userId);
  for (const g of goldenRows) raterIds.add(g.userId);

  const arbitratorIds = new Set<string>(arbitratorRoster.map((r) => r.userId));
  for (const a of arbitrationRows) arbitratorIds.add(a.arbitratorId);

  // --- Display names (chunked IN-list) --------------------------------------
  const nameRows = await chunkedByUserIds(
    [...new Set([...raterIds, ...arbitratorIds])],
    (chunk) =>
      db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, chunk)),
  );
  const nameById = new Map(nameRows.map((r) => [r.id, r.name]));
  const nameOf = (userId: string): string => nameById.get(userId) ?? userId;

  const byName = <T extends { name: string }>(a: T, b: T): number =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

  // --- Raters ---------------------------------------------------------------
  const raters: RaterPerformance[] = [];
  for (const userId of raterIds) {
    const submitted = assignmentRows.filter(
      (a): a is { userId: string; submittedAt: Date } =>
        a.userId === userId && a.submittedAt !== null && inRange(a.submittedAt),
    );
    const activeDays = new Set(submitted.map((a) => utcDay(a.submittedAt)));

    // One subject entry per (rater, pair): defensive histories could hold
    // duplicate human votes; the latest wins so a pair counts at most once.
    const subjectByPair = new Map<string, { grade: number; createdAt: Date }>();
    for (const v of humanVotes) {
      if (v.judgeId !== userId || !inRange(v.createdAt)) continue;
      const current = subjectByPair.get(v.pairId);
      if (!current || v.createdAt > current.createdAt) {
        subjectByPair.set(v.pairId, { grade: v.grade, createdAt: v.createdAt });
      }
    }

    let agreementDen = 0;
    let agreementNum = 0;
    let overturnedDen = 0;
    let overturnedNum = 0;
    let resampleDen = 0;
    let resampleNum = 0;
    for (const [pairId, vote] of subjectByPair) {
      const grades = humanGradesByPair.get(pairId) ?? [];
      if (grades.length === 2) {
        agreementDen++;
        if (grades[0] === grades[1]) agreementNum++;
      }
      const arbitration = latestArbitration.get(pairId);
      if (arbitration) {
        overturnedDen++;
        if (arbitration.grade !== vote.grade) overturnedNum++;
      }
      const record = latestResample.get(pairId);
      if (record && pairById.get(pairId)?.status === "finalized") {
        resampleDen++;
        if (record.overturned === 1) resampleNum++;
      }
    }

    const golden = goldenRows.filter((g) => g.userId === userId && inRange(g.createdAt));
    const goldenCorrect = golden.reduce((sum, g) => sum + g.correct, 0);

    raters.push({
      user_id: userId,
      name: nameOf(userId),
      completed: submitted.length,
      daily_avg: rate(submitted.length, activeDays.size),
      agreement_rate: rate(agreementNum, agreementDen),
      overturned_rate: rate(overturnedNum, overturnedDen),
      resample_overturned_rate: rate(resampleNum, resampleDen),
      golden_accuracy: rate(goldenCorrect, golden.length),
      ...(filter.includeCounts
        ? {
            counts: {
              active_days: activeDays.size,
              agreement: { num: agreementNum, den: agreementDen },
              overturned: { num: overturnedNum, den: overturnedDen },
              resample_overturned: { num: resampleNum, den: resampleDen },
              golden: { num: goldenCorrect, den: golden.length },
            },
          }
        : {}),
    });
  }
  raters.sort(byName);

  // --- Arbitrators ----------------------------------------------------------
  const arbitrators: ArbitratorPerformance[] = [];
  for (const userId of arbitratorIds) {
    const rows = arbitrationRows.filter(
      (a) => a.arbitratorId === userId && inRange(a.createdAt),
    );
    const resampledPairs = new Set(
      rows.map((a) => a.pairId).filter((pairId) => latestResample.has(pairId)),
    );
    let upheldNum = 0;
    for (const pairId of resampledPairs) {
      if (latestResample.get(pairId)?.overturned === 0) upheldNum++;
    }
    arbitrators.push({
      user_id: userId,
      name: nameOf(userId),
      arbitrated: rows.length,
      upheld_rate: rate(upheldNum, resampledPairs.size),
      ...(filter.includeCounts
        ? {
            counts: {
              upheld: { num: upheldNum, den: resampledPairs.size },
            },
          }
        : {}),
    });
  }
  arbitrators.sort(byName);

  // --- LLM judges -----------------------------------------------------------
  const llmJudges: LlmJudgePerformance[] = [];
  for (const config of configRows) {
    const votes = llmVotes.filter((v) => v.configId === config.id && inRange(v.createdAt));

    // Rates are pair-denominated: one subject entry per (config, pair).
    const subjectByPair = new Map<string, { grade: number }>();
    for (const v of votes) {
      if (!subjectByPair.has(v.pairId)) subjectByPair.set(v.pairId, { grade: v.grade });
    }

    const overturnedSubjects = collectLlmOverturnedSubjects(votes, latestArbitration);
    const overturnedDen = overturnedSubjects.length;
    const overturnedNum = overturnedSubjects.filter(
      (s) => s.arbitration.grade !== s.grade,
    ).length;
    let finalDen = 0;
    let finalNum = 0;
    for (const [pairId, vote] of subjectByPair) {
      if (pairById.get(pairId)?.status === "finalized") {
        // Same derivation as the metrics endpoints (shared helper); a
        // finalized pair always resolves, but a corrupt miss is excluded
        // from the denominator rather than counted as disagreement.
        const final = resolvePairFinal(judgmentsByPair.get(pairId) ?? []);
        if (final) {
          finalDen++;
          if (final.grade === vote.grade) finalNum++;
        }
      }
    }

    llmJudges.push({
      llm_config_id: config.id,
      name: config.name,
      model: config.model,
      judged: votes.length,
      overturned_rate: rate(overturnedNum, overturnedDen),
      final_agreement_rate: rate(finalNum, finalDen),
      ...(filter.includeCounts
        ? {
            counts: {
              overturned: { num: overturnedNum, den: overturnedDen },
              final_agreement: { num: finalNum, den: finalDen },
            },
          }
        : {}),
    });
  }
  llmJudges.sort(byName);

  return { raters, arbitrators, llm_judges: llmJudges };
}
