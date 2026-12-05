import { and, eq, inArray, lt, notExists, sql } from "drizzle-orm";
import { auditLog } from "../audit/log";
import type { DrizzleDb } from "../db/database";
import {
  assignments,
  evalRounds,
  judgments,
  pairs,
  projects,
} from "../db/schema";

/** Hours after which an unanswered pair assignment is reclaimed (M8). */
export const ASSIGNMENT_TTL_HOURS = 24;

/** Grace window before a submitted-without-judgment assignment counts as
 * wedged. A healthy submit commits its judgment within the same request —
 * seconds — so five minutes never catches an in-flight submission. */
export const WEDGE_GRACE_MINUTES = 5;

/** Only pair-bound kinds take part in recovery: their submissions write
 * judgments, and their rows fill the pair's dispatch quota. Golden/exam
 * assignments answer into golden_results and never expire. */
const RECOVERABLE_KINDS = ["initial", "resample"] as const;

/** IN-list chunks stay well under D1's 100-bound-variable cap. */
const ID_CHUNK_SIZE = 90;

export interface RecoveryResult {
  expiredAssignments: number;
  unwedgedPairs: number;
}

interface CandidateRow {
  id: string;
  projectId: string;
  tenantId: string;
}

/** One audit row per (tenant, project) group — the cron has no tenant
 * context, so attribution comes from each row's pair → round → project
 * chain. */
function groupByProject(rows: CandidateRow[]) {
  const groups = new Map<
    string,
    { tenantId: string; projectId: string; ids: string[] }
  >();
  for (const row of rows) {
    const key = `${row.tenantId}${row.projectId}`;
    const group =
      groups.get(key) ?? {
        tenantId: row.tenantId,
        projectId: row.projectId,
        ids: [],
      };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  return groups;
}

/** Selects recoverable rows with their tenant/project attribution. The
 * inner joins restrict the scan to pair-bound assignments. */
async function selectCandidates(
  db: DrizzleDb,
  where: ReturnType<typeof and>,
): Promise<CandidateRow[]> {
  return db
    .select({
      id: assignments.id,
      projectId: projects.id,
      tenantId: projects.tenantId,
    })
    .from(assignments)
    .innerJoin(pairs, eq(assignments.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(where);
}

/** Reclaims pair assignments (initial/resample) left unanswered past the
 * TTL: status → 'expired', which frees the pair's dispatch quota for other
 * raters (the quota counts non-expired rows only — see tasks.ts). The
 * rater's own (pair_id, user_id) row remains, so the same pair is never
 * re-dispatched to them. */
async function expireStaleAssignments(
  db: DrizzleDb,
  now: Date,
): Promise<number> {
  const cutoff = new Date(now.getTime() - ASSIGNMENT_TTL_HOURS * 60 * 60 * 1000);
  const candidates = await selectCandidates(
    db,
    and(
      eq(assignments.status, "assigned"),
      inArray(assignments.kind, [...RECOVERABLE_KINDS]),
      lt(assignments.assignedAt, cutoff),
    ),
  );

  let expired = 0;
  for (const group of groupByProject(candidates).values()) {
    let changes = 0;
    for (let i = 0; i < group.ids.length; i += ID_CHUNK_SIZE) {
      // The status guard keeps the sweep race-safe: a submission that landed
      // between our SELECT and this UPDATE is never reclaimed.
      const result = await db
        .update(assignments)
        .set({ status: "expired" })
        .where(
          and(
            eq(assignments.status, "assigned"),
            inArray(assignments.id, group.ids.slice(i, i + ID_CHUNK_SIZE)),
          ),
        )
        .returning({ id: assignments.id });
      changes += result.length;
    }
    if (changes > 0) {
      expired += changes;
      await auditLog(db, {
        tenantId: group.tenantId,
        projectId: group.projectId,
        action: "cron.assignment_expire",
        entity: "assignment",
        detail: { count: changes },
      });
    }
  }
  return expired;
}

/** Recovers assignments wedged at 'submitted' with no judgment (M2 debt:
 * the pair submit path claims the assignment and inserts the judgment in
 * two writes — a crash between them strands the row, and the rater's
 * retries bounce off already_submitted). The assignment returns to
 * 'assigned' so the rater simply answers again; the resubmission writes
 * the judgment, so the next sweep no longer matches the row.
 *
 * Dispatch semantics of a recovered initial assignment (M8 T5 Minor 3):
 *
 * - It is NOT re-dispatched to the same rater through tasks/next:
 *   pickCandidate's same-user notExists check sees the existing
 *   (pair_id, user_id) row (any status) and never offers that pair to them
 *   again. tasks/next only ever claims NEW pairs for the caller.
 * - The rater re-answers through the in-flight task they already hold: the
 *   crash was server-side, so their client still has the assignment_id, and
 *   once the row is back to 'assigned' their resubmission succeeds.
 * - The 24h TTL is the backstop: if the rater never re-answers, the row
 *   expires, which frees the pair's dispatch quota for OTHER raters (the
 *   original rater is still never re-dispatched that pair — the unique
 *   (pair_id, user_id) row remains). */
async function unwedgeSubmittedAssignments(
  db: DrizzleDb,
  now: Date,
): Promise<number> {
  const cutoff = new Date(now.getTime() - WEDGE_GRACE_MINUTES * 60 * 1000);
  const candidates = await selectCandidates(
    db,
    and(
      eq(assignments.status, "submitted"),
      inArray(assignments.kind, [...RECOVERABLE_KINDS]),
      lt(assignments.submittedAt, cutoff),
      notExists(
        db
          .select({ one: sql`1` })
          .from(judgments)
          .where(eq(judgments.assignmentId, assignments.id)),
      ),
    ),
  );

  let unwedged = 0;
  for (const group of groupByProject(candidates).values()) {
    let changes = 0;
    for (let i = 0; i < group.ids.length; i += ID_CHUNK_SIZE) {
      const result = await db
        .update(assignments)
        .set({ status: "assigned", submittedAt: null })
        .where(
          and(
            eq(assignments.status, "submitted"),
            inArray(assignments.id, group.ids.slice(i, i + ID_CHUNK_SIZE)),
          ),
        )
        .returning({ id: assignments.id });
      changes += result.length;
    }
    if (changes > 0) {
      unwedged += changes;
      await auditLog(db, {
        tenantId: group.tenantId,
        projectId: group.projectId,
        action: "cron.pair_unwedge",
        entity: "assignment",
        detail: { count: changes },
      });
    }
  }
  return unwedged;
}

/**
 * Hourly self-healing sweep (M8), invoked by the Worker's scheduled
 * handler. The cron fires without tenant context, so the scan is
 * table-wide (v1 is single-tenant; the per-project grouping keeps the
 * audit attribution correct for the multi-tenant future). Both passes are
 * idempotent: recovered rows leave the candidate set, so a second run
 * changes nothing and writes no audit.
 */
export async function runHourlyRecovery(
  db: DrizzleDb,
  now: Date,
): Promise<RecoveryResult> {
  const expiredAssignments = await expireStaleAssignments(db, now);
  const unwedgedPairs = await unwedgeSubmittedAssignments(db, now);
  return { expiredAssignments, unwedgedPairs };
}
