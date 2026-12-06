// Raw-SQL dialect boundary. Every dialect-specific hand-written statement lives here;
// the Postgres version is packages/core/dialect/pg/db/dialect.ts and is
// assembled over this file by scripts/build-pg.mjs. Callers keep using typed
// Drizzle queries plus these helpers, so dialect branching stays out of the
// domain code.
import { sql } from "drizzle-orm";
import { API_TOKEN_LIMIT } from "../auth/api-token";
import type { Database, DatabaseBatch, DrizzleDb } from "./database";
import { judgments } from "./schema";

/** SQLite stores every timestamp as unix seconds. Callers pass a `Date`; the
 *  driver cannot bind one in raw SQL, so the dialect helper truncates it here.
 *  The Postgres overlay binds the `Date` directly instead. */
function unixSeconds(at: Date): number {
  return Math.floor(at.getTime() / 1000);
}

/**
 * Unique-constraint targets that route handlers turn into a 409. SQLite names
 * the offending columns in the error message; the Postgres overlay matches its
 * own shape for the same five targets.
 */
export type UniqueTarget =
  | "setup_state.id"
  | "users.email"
  | "assignments.pair_user"
  | "judgments.assignment"
  | "arbitrations.pair";

/** True when `err` is the unique-constraint rejection for `target`. Drizzle
 *  wraps D1 errors as "Failed query: ..." with the real message in the cause
 *  chain, so walk the chain instead of reading only the outer message. */
export function isUniqueViolation(err: unknown, target: UniqueTarget): boolean {
  const messages: string[] = [];
  let current: unknown = err;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  const text = messages.join("\n");
  if (!text.includes("UNIQUE constraint failed")) return false;
  switch (target) {
    case "setup_state.id":
      return text.includes("setup_state.id");
    case "users.email":
      return text.includes("users.email");
    case "assignments.pair_user":
      return (
        text.includes("assignments.pair_id") && text.includes("assignments.user_id")
      );
    case "judgments.assignment":
      return text.includes("judgments.assignment_id");
    case "arbitrations.pair":
      return text.includes("arbitrations.pair_id");
    default:
      return false;
  }
}

/** Atomically claim one assignment on the given pair. The INSERT is a single
 * conditional statement: it only takes effect while the pair has fewer live
 * (non-expired) assignments than its required human votes, and derives seq
 * from COUNT(*) + 1 over ALL of the pair's rows in the same statement, so
 * concurrent claims can neither overflow the cap nor duplicate seq (expired
 * rows keep their seq, so new claims must count them for the sequence even
 * though they no longer fill the cap). Returns the affected-row count
 * (0 = pair already full). */
export async function claimAssignmentSlot(
  db: Database,
  assignmentId: string,
  pairId: string,
  userId: string,
  at: Date,
): Promise<number> {
  const result = await db.runSql(sql`
    INSERT INTO "assignments" (id, pair_id, user_id, kind, seq, status, assigned_at)
    SELECT ${assignmentId}, ${pairId}, ${userId}, 'initial',
      (SELECT COUNT(*) FROM "assignments" WHERE "pair_id" = ${pairId}) + 1,
      'assigned', ${unixSeconds(at)}
    WHERE (SELECT COUNT(*) FROM "assignments" WHERE "pair_id" = ${pairId}
        AND "status" != 'expired') <
      (SELECT "human_votes_required" FROM "pairs" WHERE "id" = ${pairId})
  `);
  return result.changes;
}

/** Atomically marks the assignment submitted. The UPDATE only takes effect
 * while the row is still 'assigned' for this user, so a duplicate (or racing)
 * submission changes 0 rows and never reaches the caller's result INSERT.
 * Returns true when this call claimed the submission. */
export async function claimAssignmentSubmission(
  db: Database,
  assignmentId: string,
  userId: string,
  at: Date,
): Promise<boolean> {
  const result = await db.runSql(sql`
    UPDATE "assignments" SET status = 'submitted', submitted_at = ${unixSeconds(at)}
    WHERE id = ${assignmentId} AND user_id = ${userId} AND status = 'assigned'
  `);
  return result.changes > 0;
}

/** Atomic cap: a single INSERT … SELECT counts active tokens and inserts in
 * the same statement, so concurrent creates cannot both pass the check and
 * exceed API_TOKEN_LIMIT. D1 applies the statement as one write transaction.
 * Returns the affected-row count (0 = cap reached). */
export async function insertApiTokenWithinLimit(
  db: Database,
  args: {
    id: string;
    tenantId: string;
    userId: string;
    name: string;
    tokenHash: string;
    prefix: string;
    createdAt: Date;
  },
): Promise<number> {
  const result = await db.runSql(sql`
    INSERT INTO "api_tokens"
      ("id", "tenant_id", "user_id", "name", "token_hash", "prefix", "created_at")
    SELECT
      ${args.id},
      ${args.tenantId},
      ${args.userId},
      ${args.name},
      ${args.tokenHash},
      ${args.prefix},
      ${unixSeconds(args.createdAt)}
    WHERE (
      SELECT COUNT(*) FROM "api_tokens"
      WHERE "tenant_id" = ${args.tenantId}
        AND "user_id" = ${args.userId}
        AND "revoked_at" IS NULL
    ) < ${API_TOKEN_LIMIT}
  `);
  return result.changes;
}

/** Atomic last-admin guard: one conditional UPDATE decides the disable. The
 * update only takes effect when the target is not an active tenant-level
 * tenant_admin, or when at least one OTHER active tenant-level tenant_admin
 * exists. Because it is a single statement, two concurrent disables of the
 * last two admins cannot both succeed. Returns the affected-row count
 * (0 = guard rejected the write). */
export async function disableMemberWithAdminGuard(
  db: Database,
  args: { id: string; tenantId: string; name?: string },
): Promise<number> {
  const setName =
    args.name !== undefined ? sql`"name" = ${args.name}, ` : sql``;
  const result = await db.runSql(sql`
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
  return result.changes;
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
  db: Database,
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
    createdAt: Date;
  },
): Promise<void> {
  await db.runSql(sql`
    INSERT INTO "judgments" (id, pair_id, assignment_id, source, grade, reason, confidence, judge_id, llm_config_id, created_at)
    SELECT ${args.id}, ${args.pairId}, NULL, 'llm', ${args.grade}, ${args.reason}, ${args.confidence}, NULL, ${args.llmConfigId}, ${unixSeconds(args.createdAt)}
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
  db: Database,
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
  await db.runSql(sql`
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

// NOTE: drizzle emits the target column list in SCHEMA-definition order
// (…, reason, confidence, judge_id, llm_config_id, created_at), so each
// SELECT's third NULL fills the M9 confidence and the second NULL fills the
// M7 llm_config_id.

/** Statement for automatic label reuse: finalizes a still-pending pair by
 *  recording a `source='reused'` judgment with the active label's grade. The
 *  guarded UPDATE that flips the pair stays in the caller's unitOfWork batch,
 *  so both statements observe the same pre-transition state. */
export function buildInsertReuseJudgment(
  tx: DrizzleDb,
  args: { id: string; pairId: string; grade: number; reason: string; at: Date },
): DatabaseBatch {
  return tx.insert(judgments).select(sql`
    SELECT ${args.id}, id, NULL, 'reused', ${args.grade},
      ${args.reason}, NULL, NULL, NULL, ${unixSeconds(args.at)}
    FROM "pairs"
    WHERE id = ${args.pairId} AND status = 'pending' AND skip_reuse_detection = 0
  `);
}

/** Statement for PM invalidation exemptions: finalizes a queued pair by
 *  recording a `source='reused'` judgment whose grade is the staged
 *  `prev_grade`. As with reuse, the guarded UPDATE stays in the same
 *  unitOfWork batch. */
export function buildInsertInvalidatedJudgment(
  tx: DrizzleDb,
  args: { id: string; pairId: string; reason: string; at: Date },
): DatabaseBatch {
  return tx.insert(judgments).select(sql`
    SELECT ${args.id}, id, NULL, 'reused', prev_grade,
      ${args.reason}, NULL, NULL, NULL, ${unixSeconds(args.at)}
    FROM "pairs"
    WHERE id = ${args.pairId} AND status = 'invalidated' AND prev_grade IS NOT NULL
  `);
}
