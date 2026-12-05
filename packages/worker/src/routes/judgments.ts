import { and, eq, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { auditLog } from "../audit/log";
import { createDb } from "../db/client";
import { unitOfWork } from "../db/unit-of-work";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldLabels,
  goldenResults,
  goldenTasks,
  judgments,
  pairs,
  projects,
  raterQualifications,
  resampleRecords,
} from "../db/schema";
import { checkBreaker, parseQcConfig } from "../judging/breaker";
import { parseLevels, reasonRequired, validateGrade } from "../judging/grading";
import { syncRoundStatus } from "../judging/round-status";
import { resolvePairVotes } from "../judging/votes";
import { requireAuth } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = ReturnType<typeof createDb>;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Loads the assignment together with its pair, round, and owning project,
 * scoped to the caller's tenant. Returns null for unknown or cross-tenant
 * ids so both are indistinguishable (404). */
async function loadAssignmentContext(db: Db, assignmentId: string, tenantId: string) {
  const rows = await db
    .select({
      assignment: assignments,
      pairId: pairs.id,
      roundId: pairs.roundId,
      projectId: projects.id,
      gradingConfig: projects.gradingConfig,
    })
    .from(assignments)
    .innerJoin(pairs, eq(assignments.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(assignments.id, assignmentId), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows[0] ?? null;
}

/** Atomically marks the assignment submitted. The UPDATE only takes effect
 * while the row is still `assigned` for this user, so a duplicate (or
 * racing) submission changes 0 rows and never reaches the judgment INSERT.
 * Returns true when this call claimed the submission. */
async function claimSubmission(
  db: Db,
  assignmentId: string,
  userId: string,
): Promise<boolean> {
  const result = await db.run(sql`
    UPDATE "assignments" SET status = 'submitted', submitted_at = unixepoch()
    WHERE id = ${assignmentId} AND user_id = ${userId} AND status = 'assigned'
  `);
  return result.meta.changes > 0;
}

/** True when `err` is the D1 unique-constraint rejection from the resample
 *  judgment partial unique index — i.e. a concurrent retry of the same
 *  crashed resample claim already committed its judgment. Drizzle wraps D1
 *  errors, so walk the cause chain. */
function isResampleJudgmentConflict(err: unknown): boolean {
  const messages: string[] = [];
  let current: unknown = err;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  const text = messages.join("\n");
  return (
    text.includes("UNIQUE constraint failed") &&
    text.includes("judgments.assignment_id")
  );
}

/**
 * Golden in-task submission (M4).
 *
 * Mirrors the pair-task contract exactly — same invalid_grade /
 * reason_required validation, same 404/409 semantics, same
 * `{ result: 'recorded' }` success body — so the blind cannot be probed
 * through status codes or error shapes. Writes golden_results
 * (context='in_task', correct = grade matches the golden task) and bumps
 * golden_tasks.use_count; pairs, judgments and gold_labels are never
 * touched. Afterwards the circuit breaker runs: 'suspend' flips the
 * rater_qualifications row, 'alert' writes nothing (the QC endpoint
 * derives alert events from golden_results).
 */
async function submitGolden(
  c: Context<TenantAppEnv>,
  db: Db,
  assignmentId: string,
  tenantId: string,
  userId: string,
): Promise<Response> {
  const rows = await db
    .select({
      assignment: assignments,
      task: goldenTasks,
      gradingConfig: projects.gradingConfig,
      qcConfig: projects.qcConfig,
      projectId: projects.id,
      projectTenantId: projects.tenantId,
    })
    .from(assignments)
    .innerJoin(goldenTasks, eq(assignments.goldenTaskId, goldenTasks.id))
    .innerJoin(projects, eq(goldenTasks.projectId, projects.id))
    .where(eq(assignments.id, assignmentId))
    .limit(1);
  const ctx = rows[0];
  // Unknown, cross-tenant, non-golden, or another user's assignment are
  // all the same 404.
  if (
    !ctx ||
    ctx.projectTenantId !== tenantId ||
    ctx.assignment.kind !== "golden" ||
    ctx.assignment.userId !== userId
  ) {
    return c.json({ error: "not_found" }, 404);
  }
  if (ctx.assignment.status === "submitted") {
    return c.json({ error: "already_submitted" }, 409);
  }
  if (ctx.assignment.status !== "assigned") {
    return c.json({ error: "not_found" }, 404);
  }

  let body: unknown = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const payload = (body ?? {}) as { grade?: unknown; reason?: unknown };

  const grade = validateGrade(payload.grade, parseLevels(ctx.gradingConfig));
  if (grade === null) {
    return c.json({ error: "invalid_grade" }, 400);
  }
  const reason =
    typeof payload.reason === "string" && payload.reason.trim() !== ""
      ? payload.reason
      : null;
  if (reasonRequired(grade) && reason === null) {
    return c.json({ error: "reason_required" }, 400);
  }

  if (!(await claimSubmission(db, assignmentId, userId))) {
    // The row changed between our read and the write: re-read to answer
    // with the precise status without creating a second result.
    const [current] = await db
      .select({ status: assignments.status })
      .from(assignments)
      .where(eq(assignments.id, assignmentId))
      .limit(1);
    if (current?.status === "submitted") {
      return c.json({ error: "already_submitted" }, 409);
    }
    return c.json({ error: "not_found" }, 404);
  }

  const correct = grade === ctx.task.grade ? 1 : 0;
  await db.insert(goldenResults).values({
    id: crypto.randomUUID(),
    goldenTaskId: ctx.task.id,
    userId,
    assignmentId,
    grade,
    correct,
    reason,
    context: "in_task",
  });
  await db
    .update(goldenTasks)
    .set({ useCount: sql`${goldenTasks.useCount} + 1` })
    .where(eq(goldenTasks.id, ctx.task.id));

  const qc = parseQcConfig(ctx.qcConfig);
  const verdict = await checkBreaker(db, ctx.projectId, userId, qc.breaker);
  if (verdict.triggered && verdict.reason && qc.breaker.action === "suspend") {
    // Atomic upsert on the (project_id, user_id) unique index. A
    // suspension keeps the row's exam history (exam_score, qualified_at).
    await db
      .insert(raterQualifications)
      .values({
        id: crypto.randomUUID(),
        projectId: ctx.projectId,
        userId,
        status: "suspended",
        suspendedAt: new Date(),
        suspendReason: verdict.reason,
      })
      .onConflictDoUpdate({
        target: [raterQualifications.projectId, raterQualifications.userId],
        set: {
          status: "suspended",
          suspendedAt: new Date(),
          suspendReason: verdict.reason,
        },
      });
    await auditLog(db, {
      tenantId,
      projectId: ctx.projectId,
      userId,
      action: "breaker.suspend",
      entity: "user",
      entityId: userId,
      detail: { reason: verdict.reason },
    });
  }

  return c.json({ result: "recorded" });
}

/**
 * Resample submission (M4).
 *
 * Mirrors the pair-task contract exactly — same 404/409 semantics, same
 * invalid_grade / reason_required validation, same `{ result: 'recorded' }`
 * success body for overturn and hold alike, so the rater cannot probe
 * whether their re-grade flipped the pair.
 *
 * Writes one judgment (source='resample') and one resample_records row
 * whose original_grade is the pair's ACTIVE gold label at submission time
 * (a finalized pair always has one; a miss is data corruption → 409
 * `no_active_label`, checked before the submission is claimed so the
 * assignment stays retryable).
 *
 * No overturn (regrade equals the active label): the pair stays
 * `finalized`, the label is untouched, the round stays `done` — zero side
 * effects beyond the two audit rows. Overturn: the two audit rows, the
 * pair's return to `arbitration`, and the round's done → arbitrating
 * transition commit in one D1 batch. The final ruling then follows the
 * existing arbitration path (finalizePair writes the next gold_label
 * version).
 */
async function submitResample(
  c: Context<TenantAppEnv>,
  db: Db,
  assignmentId: string,
  tenantId: string,
  userId: string,
): Promise<Response> {
  const rows = await db
    .select({
      assignment: assignments,
      pairId: pairs.id,
      queryId: pairs.queryId,
      productId: pairs.productId,
      roundId: pairs.roundId,
      projectId: projects.id,
      gradingConfig: projects.gradingConfig,
    })
    .from(assignments)
    .innerJoin(pairs, eq(assignments.pairId, pairs.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(assignments.id, assignmentId), eq(projects.tenantId, tenantId)))
    .limit(1);
  const ctx = rows[0];
  // Unknown, cross-tenant, or another user's assignment are the same 404.
  if (!ctx || ctx.assignment.userId !== userId) {
    return c.json({ error: "not_found" }, 404);
  }
  if (ctx.assignment.status === "submitted") {
    const previous = await db
      .select({ id: judgments.id })
      .from(judgments)
      .where(
        and(
          eq(judgments.assignmentId, assignmentId),
          eq(judgments.source, "resample"),
        ),
      )
      .limit(1);
    if (previous.length > 0) {
      return c.json({ error: "already_submitted" }, 409);
    }
    // Otherwise a previous attempt claimed the assignment but crashed before
    // the atomic write batch. Let the same submission resume that incomplete
    // claim instead of permanently stranding the pair at already_submitted.
  } else if (ctx.assignment.status !== "assigned") {
    return c.json({ error: "not_found" }, 404);
  }

  let body: unknown = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const payload = (body ?? {}) as { grade?: unknown; reason?: unknown };

  const grade = validateGrade(payload.grade, parseLevels(ctx.gradingConfig));
  if (grade === null) {
    return c.json({ error: "invalid_grade" }, 400);
  }
  const reason =
    typeof payload.reason === "string" && payload.reason.trim() !== ""
      ? payload.reason
      : null;
  if (reasonRequired(grade) && reason === null) {
    return c.json({ error: "reason_required" }, 400);
  }

  const labels = await db
    .select({ grade: goldLabels.grade })
    .from(goldLabels)
    .where(
      and(
        eq(goldLabels.projectId, ctx.projectId),
        eq(goldLabels.queryId, ctx.queryId),
        eq(goldLabels.productId, ctx.productId),
        eq(goldLabels.active, 1),
      ),
    )
    .limit(1);
  const original = labels[0];
  if (!original) {
    return c.json({ error: "no_active_label" }, 409);
  }

  if (
    ctx.assignment.status === "assigned" &&
    !(await claimSubmission(db, assignmentId, userId))
  ) {
    // The row changed between our read and the write: re-read to answer
    // with the precise status without creating a second judgment.
    const [current] = await db
      .select({ status: assignments.status })
      .from(assignments)
      .where(eq(assignments.id, assignmentId))
      .limit(1);
    if (current?.status === "submitted") {
      return c.json({ error: "already_submitted" }, 409);
    }
    return c.json({ error: "not_found" }, 404);
  }

  const overturned = grade !== original.grade;

  // The recovery path's existence check runs OUTSIDE this batch, so two
  // concurrent retries of a crashed claim can both reach the write. The
  // judgments_assignment_id_resample_unique index is the backstop: the
  // loser's batch violates it and rolls back atomically (judgment AND
  // resample_records row together), and we answer the established duplicate
  // 409 instead of committing a second judgment/record or a bare 500.
  try {
    await unitOfWork(db, (tx) => {
      const judgmentWrite = tx.insert(judgments).values({
        id: crypto.randomUUID(),
        pairId: ctx.pairId,
        assignmentId,
        source: "resample",
        grade,
        reason,
        judgeId: userId,
      });
      const recordWrite = tx.insert(resampleRecords).values({
        id: crypto.randomUUID(),
        roundId: ctx.roundId,
        pairId: ctx.pairId,
        originalGrade: original.grade,
        regrade: grade,
        overturned: overturned ? 1 : 0,
      });
      if (!overturned) return [judgmentWrite, recordWrite];
      // One D1 batch is one atomic commit: an overturned audit record can
      // never commit without both the pair reflow and the round reopening.
      // Keeping the known done→arbitrating transition here also removes the
      // formerly unrecoverable post-batch syncRoundStatus failure window.
      //
      // The reflow also closes the pair's current arbitration episode (M8):
      // flipping its active ruling to inactive is what lets the upcoming
      // re-arbitration write a fresh active row under the partial unique
      // index. A pair overturned before ever being arbitrated has no active
      // row, so the update is a harmless no-op there.
      return [
        judgmentWrite,
        recordWrite,
        tx
          .update(arbitrations)
          .set({ active: 0 })
          .where(and(eq(arbitrations.pairId, ctx.pairId), eq(arbitrations.active, 1))),
        tx.update(pairs).set({ status: "arbitration" }).where(eq(pairs.id, ctx.pairId)),
        tx
          .update(evalRounds)
          .set({ status: "arbitrating" })
          .where(and(eq(evalRounds.id, ctx.roundId), eq(evalRounds.status, "done"))),
      ];
    });
  } catch (error) {
    if (isResampleJudgmentConflict(error)) {
      return c.json({ error: "already_submitted" }, 409);
    }
    throw error;
  }

  return c.json({ result: "recorded" });
}

/**
 * Dual-rating judgment submission (M2; M4 adds the golden branch).
 *
 * POST /api/tasks/:assignmentId/submit  body { grade, reason? }
 *
 * Ownership and status are checked before anything is written: an unknown,
 * cross-tenant, or another user's assignment is a 404 (existence never
 * leaks); an already-submitted one is a 409. Grades are validated against
 * the project's grading levels (`invalid_grade`); low grades (< 2) need a
 * non-empty reason (`reason_required`).
 *
 * kind='golden' assignments take the golden path (submitGolden): a
 * golden_results row + use_count bump + circuit-breaker check, never
 * touching pairs/judgments/labels. kind='resample' assignments take the
 * resample path (submitResample): a source='resample' judgment + a
 * resample_records row, with an overturn reflowing the pair to
 * arbitration. kind='initial' follows the pair path below.
 *
 * The write path is gated by a conditional UPDATE on
 * (id, user_id, status='assigned'): it makes duplicate submission atomic
 * (0 rows changed → 409, no judgment row, no pair movement), then the
 * human judgment is inserted.
 *
 * Resolution counts the pair's human judgments afterwards: the first one
 * moves the pair to `rating` (`recorded`); the second agrees via
 * finalizePair (`agreed`) or moves the pair to `arbitration` and lets
 * syncRoundStatus advance the round (`to_arbitration`). The response never
 * carries the peer judge's grade.
 */
app.post("/tasks/:assignmentId/submit", async (c) => {
  const db = dbFor(c);
  const assignmentId = c.req.param("assignmentId") ?? "";
  const tenantId = c.get("tenantId");
  const userId = c.get("session").userId;

  // Route by kind before loading context: golden assignments have no
  // pair, so the pair-joining context query below would drop them.
  const bare = await db
    .select({ kind: assignments.kind, userId: assignments.userId })
    .from(assignments)
    .where(eq(assignments.id, assignmentId))
    .limit(1);
  if (bare.length === 0 || bare[0].userId !== userId) {
    return c.json({ error: "not_found" }, 404);
  }
  if (bare[0].kind === "golden") {
    return submitGolden(c, db, assignmentId, tenantId, userId);
  }
  if (bare[0].kind === "resample") {
    return submitResample(c, db, assignmentId, tenantId, userId);
  }

  const ctx = await loadAssignmentContext(db, assignmentId, tenantId);
  // Another user's assignment is the same 404 as a missing one.
  if (!ctx || ctx.assignment.userId !== userId) {
    return c.json({ error: "not_found" }, 404);
  }
  if (ctx.assignment.status === "submitted") {
    return c.json({ error: "already_submitted" }, 409);
  }
  if (ctx.assignment.status !== "assigned") {
    return c.json({ error: "not_found" }, 404);
  }

  let body: unknown = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const payload = (body ?? {}) as { grade?: unknown; reason?: unknown };

  const grade = validateGrade(payload.grade, parseLevels(ctx.gradingConfig));
  if (grade === null) {
    return c.json({ error: "invalid_grade" }, 400);
  }
  const reason =
    typeof payload.reason === "string" && payload.reason.trim() !== ""
      ? payload.reason
      : null;
  if (reasonRequired(grade) && reason === null) {
    return c.json({ error: "reason_required" }, 400);
  }

  if (!(await claimSubmission(db, assignmentId, userId))) {
    // The row changed between our read and the write: re-read to answer
    // with the precise status without creating a second judgment.
    const [current] = await db
      .select({ status: assignments.status })
      .from(assignments)
      .where(eq(assignments.id, assignmentId))
      .limit(1);
    if (current?.status === "submitted") {
      return c.json({ error: "already_submitted" }, 409);
    }
    return c.json({ error: "not_found" }, 404);
  }

  const judgmentId = crypto.randomUUID();
  await db.insert(judgments).values({
    id: judgmentId,
    pairId: ctx.pairId,
    assignmentId,
    source: "human",
    grade,
    reason,
    judgeId: userId,
  });

  const resolution = await resolvePairVotes(db, ctx.pairId);
  const auditEntry = {
    tenantId,
    projectId: ctx.projectId,
    userId,
    action: "judgment.submit",
    entity: "judgment",
    entityId: judgmentId,
    detail: {
      pair_id: ctx.pairId,
      assignment_id: assignmentId,
      grade,
      result: resolution === "waiting" ? "recorded" : resolution,
    },
  };
  if (resolution === "waiting") {
    await auditLog(db, auditEntry);
    return c.json({ result: "recorded" });
  }

  // Late submissions can repeat a terminal resolution. syncRoundStatus is
  // an idempotent derivation with conditional writes, so repeating it is safe.
  await syncRoundStatus(db, ctx.roundId);
  await auditLog(db, auditEntry);
  return c.json({ result: resolution });
});

export default app;
