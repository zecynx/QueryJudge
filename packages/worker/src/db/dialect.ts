// Raw-SQL dialect boundary. Every hand-written statement lives here so a
// future non-D1 dialect only has to be rewritten in this module; callers keep
// using typed Drizzle queries plus these typed helpers.
import { sql } from "drizzle-orm";
import { API_TOKEN_LIMIT } from "../auth/api-token";
import type { DrizzleDb } from "./client";

/** Atomically claim one assignment on the given pair. The INSERT is a single
 * conditional statement: it only takes effect while the pair has fewer live
 * (non-expired) assignments than its required human votes, and derives seq
 * from COUNT(*) + 1 over ALL of the pair's rows in the same statement, so
 * concurrent claims can neither overflow the cap nor duplicate seq (expired
 * rows keep their seq, so new claims must count them for the sequence even
 * though they no longer fill the cap). Returns the affected-row count
 * (0 = pair already full). */
export async function claimAssignmentSlot(
  db: DrizzleDb,
  assignmentId: string,
  pairId: string,
  userId: string,
): Promise<number> {
  const result = await db.run(sql`
    INSERT INTO "assignments" (id, pair_id, user_id, kind, seq, status, assigned_at)
    SELECT ${assignmentId}, ${pairId}, ${userId}, 'initial',
      (SELECT COUNT(*) FROM "assignments" WHERE "pair_id" = ${pairId}) + 1,
      'assigned', unixepoch()
    WHERE (SELECT COUNT(*) FROM "assignments" WHERE "pair_id" = ${pairId}
        AND "status" != 'expired') <
      (SELECT "human_votes_required" FROM "pairs" WHERE "id" = ${pairId})
  `);
  return result.meta.changes;
}

/** Atomically marks the assignment submitted. The UPDATE only takes effect
 * while the row is still 'assigned' for this user, so a duplicate (or racing)
 * submission changes 0 rows and never reaches the caller's result INSERT.
 * Returns true when this call claimed the submission. */
export async function claimAssignmentSubmission(
  db: DrizzleDb,
  assignmentId: string,
  userId: string,
): Promise<boolean> {
  const result = await db.run(sql`
    UPDATE "assignments" SET status = 'submitted', submitted_at = unixepoch()
    WHERE id = ${assignmentId} AND user_id = ${userId} AND status = 'assigned'
  `);
  return result.meta.changes > 0;
}

/** Atomic cap: a single INSERT … SELECT counts active tokens and inserts in
 * the same statement, so concurrent creates cannot both pass the check and
 * exceed API_TOKEN_LIMIT. D1 applies the statement as one write transaction.
 * Returns the affected-row count (0 = cap reached). */
export async function insertApiTokenWithinLimit(
  db: DrizzleDb,
  args: {
    id: string;
    tenantId: string;
    userId: string;
    name: string;
    tokenHash: string;
    prefix: string;
    createdAtSeconds: number;
  },
): Promise<number> {
  const result = await db.run(sql`
    INSERT INTO "api_tokens"
      ("id", "tenant_id", "user_id", "name", "token_hash", "prefix", "created_at")
    SELECT
      ${args.id},
      ${args.tenantId},
      ${args.userId},
      ${args.name},
      ${args.tokenHash},
      ${args.prefix},
      ${args.createdAtSeconds}
    WHERE (
      SELECT COUNT(*) FROM "api_tokens"
      WHERE "tenant_id" = ${args.tenantId}
        AND "user_id" = ${args.userId}
        AND "revoked_at" IS NULL
    ) < ${API_TOKEN_LIMIT}
  `);
  return result.meta.changes;
}

/** Atomic last-admin guard: one conditional UPDATE decides the disable. The
 * update only takes effect when the target is not an active tenant-level
 * tenant_admin, or when at least one OTHER active tenant-level tenant_admin
 * exists. Because it is a single statement, two concurrent disables of the
 * last two admins cannot both succeed. Returns the affected-row count
 * (0 = guard rejected the write). */
export async function disableMemberWithAdminGuard(
  db: DrizzleDb,
  args: { id: string; tenantId: string; name?: string },
): Promise<number> {
  const setName =
    args.name !== undefined ? sql`"name" = ${args.name}, ` : sql``;
  const result = await db.run(sql`
    UPDATE "users" SET ${setName}"status" = 'disabled'
    WHERE "users"."id" = ${args.id} AND (
      "users"."status" != 'active'
      OR NOT EXISTS (
        SELECT 1 FROM "memberships"
        WHERE "memberships"."user_id" = "users"."id"
          AND "memberships"."tenant_id" = ${args.tenantId}
          AND "memberships"."role" = 'tenant_admin'
          AND "memberships"."project_id" IS NULL
      )
      OR EXISTS (
        SELECT 1 FROM "memberships" INNER JOIN "users" AS "other_users"
          ON "other_users"."id" = "memberships"."user_id"
        WHERE "memberships"."tenant_id" = ${args.tenantId}
          AND "memberships"."role" = 'tenant_admin'
          AND "memberships"."project_id" IS NULL
          AND "other_users"."tenant_id" = ${args.tenantId}
          AND "other_users"."status" = 'active'
          AND "memberships"."user_id" != "users"."id"
      )
    )
  `);
  return result.meta.changes;
}

/** Conditional LLM vote insert (idempotent redelivery): the vote lands only
 * while the pair is still pending/rating, no llm vote from this config
 * exists, and the SAME pending job generation is still live. Fallback deletes
 * jobs; retry resets failed attempts to zero. Either action makes this
 * in-flight provider result ineligible, so it cannot add a late vote. The
 * guard observes the same pre-transition state as the insert. Column list is
 * explicit (id, pair_id, assignment_id, source, grade, reason, confidence,
 * judge_id, llm_config_id, created_at) — llm votes carry no assignment/judge.
 * Missing model confidence remains NULL. */
export async function insertLlmVoteIfEligible(
  db: DrizzleDb,
  args: {
    id: string;
    pairId: string;
    llmConfigId: string;
    grade: number;
    reason: string;
    confidence: number | null;
    jobId: string;
    roundId: string;
    attempts: number;
  },
): Promise<void> {
  await db.run(sql`
    INSERT INTO "judgments" (id, pair_id, assignment_id, source, grade, reason, confidence, judge_id, llm_config_id, created_at)
    SELECT ${args.id}, ${args.pairId}, NULL, 'llm', ${args.grade}, ${args.reason}, ${args.confidence}, NULL, ${args.llmConfigId}, unixepoch()
    FROM "pairs"
    WHERE id = ${args.pairId} AND status IN ('pending', 'rating')
      AND NOT EXISTS (
        SELECT 1 FROM "judgments"
        WHERE pair_id = ${args.pairId} AND source = 'llm' AND llm_config_id = ${args.llmConfigId}
      )
      AND EXISTS (
        SELECT 1 FROM "llm_jobs"
        WHERE id = ${args.jobId} AND pair_id = ${args.pairId}
          AND round_id = ${args.roundId} AND llm_config_id = ${args.llmConfigId}
          AND status = 'pending' AND attempts = ${args.attempts}
      )
  `);
}

/** Conditional cascade-job insert: only the original pending primary
 * generation on an LLM-owned pair may create secondary work. The inserted
 * row is the secondary job; `primaryJobId`, `primaryLlmConfigId` and
 * `attempts` identify the primary generation re-checked by the guard.
 * ON CONFLICT DO NOTHING keeps a concurrent duplicate escalation idempotent. */
export async function insertCascadeJobIfEligible(
  db: DrizzleDb,
  job: {
    id: string;
    roundId: string;
    pairId: string;
    llmConfigId: string;
    promptVersion: number;
    model: string;
    promptTemplate: string;
    primaryJobId: string;
    primaryLlmConfigId: string;
    attempts: number;
  },
): Promise<void> {
  await db.run(sql`
    INSERT INTO "llm_jobs" (id, round_id, pair_id, llm_config_id, prompt_version, model, prompt_template)
    SELECT ${job.id}, ${job.roundId}, ${job.pairId},
      ${job.llmConfigId}, ${job.promptVersion},
      ${job.model}, ${job.promptTemplate}
    WHERE EXISTS (
      SELECT 1 FROM "llm_jobs" AS "primary_job"
      INNER JOIN "pairs" ON "pairs"."id" = "primary_job"."pair_id"
      WHERE "primary_job"."id" = ${job.primaryJobId}
        AND "primary_job"."round_id" = ${job.roundId}
        AND "primary_job"."llm_config_id" = ${job.primaryLlmConfigId}
        AND "primary_job"."status" = 'pending'
        AND "primary_job"."attempts" = ${job.attempts}
        AND "pairs"."id" = ${job.pairId}
        AND "pairs"."human_votes_required" = 0
    )
    ON CONFLICT DO NOTHING
  `);
}
