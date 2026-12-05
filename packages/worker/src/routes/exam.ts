import { and, count, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import {
  assignments,
  goldenResults,
  goldenTasks,
  productSnapshots,
  projects,
  queries,
  raterQualifications,
} from "../db/schema";
import { parseLevels, validateGrade } from "../judging/grading";
import { jsonColumn } from "../judging/json";
import { parseExamConfig } from "../judging/qualification";
import { requireAuth } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = ReturnType<typeof createDb>;
type Project = typeof projects.$inferSelect;
type Assignment = typeof assignments.$inferSelect;
type Snapshot = typeof productSnapshots.$inferSelect;

/** Assignment INSERT chunks stay well under D1's 100-bound-variable cap
 * (8 columns per row). */
const INSERT_CHUNK_SIZE = 10;

const app = new Hono<TenantAppEnv>();

// Any authenticated user may take an exam (self-scoped); no role gate.
app.use("*", requireAuth, tenantScope);

/** Loads the project scoped to the caller's tenant; cross-tenant ids are
 * indistinguishable from missing rows (404), matching golden.ts. */
async function findOwningProject(
  db: Db,
  id: string,
  tenantId: string,
): Promise<Project | null> {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows[0] ?? null;
}

/** The project's most recently captured snapshot of one product
 * (captured_at DESC, id DESC tiebreak — the same rule as the golden bank).
 * Products without any snapshot serialize as `product: null`. */
async function latestSnapshot(
  db: Db,
  projectId: string,
  productId: string,
): Promise<Snapshot | null> {
  const rows = await db
    .select()
    .from(productSnapshots)
    .where(
      and(
        eq(productSnapshots.projectId, projectId),
        eq(productSnapshots.productId, productId),
      ),
    )
    .orderBy(desc(productSnapshots.capturedAt), desc(productSnapshots.id))
    .limit(1);
  return rows[0] ?? null;
}

function serializeProduct(snapshot: Snapshot | null) {
  if (!snapshot) {
    return null;
  }
  return {
    title: snapshot.title,
    category: snapshot.category,
    image_url: snapshot.imageUrl,
    price: snapshot.price,
    attrs: jsonColumn(snapshot.attrs),
  };
}

/** All exam assignments of one user in one project, newest first.
 * Assignments carry no project_id, so the scope comes from the golden
 * task's project. */
async function listExamAssignments(
  db: Db,
  projectId: string,
  userId: string,
): Promise<Assignment[]> {
  const rows = await db
    .select({ assignment: assignments })
    .from(assignments)
    .innerJoin(goldenTasks, eq(assignments.goldenTaskId, goldenTasks.id))
    .where(
      and(
        eq(assignments.userId, userId),
        eq(assignments.kind, "exam"),
        eq(goldenTasks.projectId, projectId),
      ),
    )
    .orderBy(desc(assignments.assignedAt), desc(assignments.id));
  return rows.map((r) => r.assignment);
}

/** The current exam batch: every assignment sharing the newest assigned_at.
 * Batch creation keeps assigned_at strictly increasing across batches (see
 * start), so the newest timestamp identifies exactly one batch — earlier
 * retakes never leak into progress or scoring. */
function currentBatch(all: Assignment[]): Assignment[] {
  if (all.length === 0) {
    return [];
  }
  const latest = all[0].assignedAt.getTime();
  return all.filter((a) => a.assignedAt.getTime() === latest);
}

/**
 * Rater qualification exam (M4).
 *
 * POST /api/projects/:id/exam/start  (any authenticated user)
 *
 * Draws min(examSize, active pool) golden tasks and creates one kind='exam'
 * assignment per task (pair_id null, golden_task_id set). An empty active
 * pool is a 409 `golden_pool_empty`. While any exam assignment is still
 * unanswered the endpoint is idempotent: it returns the existing batch's
 * size instead of drawing a new one.
 */
app.post("/projects/:id/exam/start", async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");
  const userId = c.get("session").userId;

  const project = await findOwningProject(db, projectId, tenantId);
  if (!project) {
    return c.json({ error: "not_found" }, 404);
  }

  const existing = currentBatch(await listExamAssignments(db, projectId, userId));
  if (existing.some((a) => a.status === "assigned")) {
    return c.json({ exam: { total: existing.length } });
  }

  const { examSize } = parseExamConfig(project.qcConfig);
  const poolRows = await db
    .select({ n: count() })
    .from(goldenTasks)
    .where(and(eq(goldenTasks.projectId, projectId), eq(goldenTasks.active, 1)));
  const poolSize = poolRows[0].n;
  if (poolSize === 0) {
    return c.json({ error: "golden_pool_empty" }, 409);
  }

  const total = Math.min(examSize, poolSize);
  const tasks = await db
    .select()
    .from(goldenTasks)
    .where(and(eq(goldenTasks.projectId, projectId), eq(goldenTasks.active, 1)))
    .orderBy(sql`RANDOM()`)
    .limit(total);

  // assigned_at must increase strictly across batches so the newest
  // timestamp always identifies exactly one batch, even when a retake
  // starts within the same second the previous batch was created.
  const prevMs = existing.length > 0 ? existing[0].assignedAt.getTime() : 0;
  const startSec = Math.max(
    Math.floor(Date.now() / 1000),
    Math.floor(prevMs / 1000) + 1,
  );
  const assignedAt = new Date(startSec * 1000);

  const rows = tasks.map((task, i) => ({
    id: crypto.randomUUID(),
    pairId: null,
    userId,
    kind: "exam" as const,
    seq: i + 1,
    status: "assigned" as const,
    assignedAt,
    goldenTaskId: task.id,
  }));
  for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
    await db.insert(assignments).values(rows.slice(i, i + INSERT_CHUNK_SIZE));
  }
  return c.json({ exam: { total } }, 201);
});

/**
 * GET /api/projects/:id/exam/next
 *
 * Returns the earliest unanswered question of the current batch as
 * `{ question: { assignment_id, query, product } }` — never the standard
 * answer (grade) or rationale. Once every question is answered the batch
 * is scored: `{ question: null, result: { score, passed, total, correct } }`.
 * A pass (score ≥ examPassScore) upserts rater_qualifications to
 * 'qualified'; a failure writes nothing, so the rater stays 'required'
 * and may simply start a new exam. Without any exam the response is
 * `{ question: null, result: null }`.
 */
app.get("/projects/:id/exam/next", async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");
  const userId = c.get("session").userId;

  const project = await findOwningProject(db, projectId, tenantId);
  if (!project) {
    return c.json({ error: "not_found" }, 404);
  }

  const batch = currentBatch(await listExamAssignments(db, projectId, userId));
  if (batch.length === 0) {
    return c.json({ question: null, result: null });
  }

  const pending = batch
    .filter((a) => a.status === "assigned")
    .sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1));
  if (pending.length > 0) {
    const current = pending[0];
    const taskRows = await db
      .select({ task: goldenTasks, queryText: queries.text })
      .from(goldenTasks)
      .innerJoin(queries, eq(goldenTasks.queryId, queries.id))
      .where(eq(goldenTasks.id, current.goldenTaskId ?? ""))
      .limit(1);
    const found = taskRows[0];
    if (!found) {
      // Dangling golden_task reference; treat as missing.
      return c.json({ error: "not_found" }, 404);
    }
    const snapshot = await latestSnapshot(db, projectId, found.task.productId);
    return c.json({
      question: {
        assignment_id: current.id,
        query: { text: found.queryText },
        product: serializeProduct(snapshot),
      },
    });
  }

  // Every question answered: score the batch.
  const { examPassScore } = parseExamConfig(project.qcConfig);
  const resultRows = await db
    .select({ correct: goldenResults.correct })
    .from(goldenResults)
    .innerJoin(assignments, eq(goldenResults.assignmentId, assignments.id))
    .innerJoin(goldenTasks, eq(assignments.goldenTaskId, goldenTasks.id))
    .where(
      and(
        eq(goldenResults.userId, userId),
        eq(goldenResults.context, "exam"),
        eq(goldenTasks.projectId, projectId),
        eq(assignments.assignedAt, batch[0].assignedAt),
      ),
    );
  const correct = resultRows.filter((r) => r.correct === 1).length;
  const total = batch.length;
  const score = correct / total;
  const passed = score >= examPassScore;

  if (passed) {
    // Atomic upsert on the (project_id, user_id) unique index: concurrent
    // scoring calls cannot race into a duplicate-key error. Re-qualification
    // also clears a previous suspension.
    await db
      .insert(raterQualifications)
      .values({
        id: crypto.randomUUID(),
        projectId,
        userId,
        status: "qualified",
        examScore: score,
        qualifiedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [raterQualifications.projectId, raterQualifications.userId],
        set: {
          status: "qualified",
          examScore: score,
          qualifiedAt: new Date(),
          suspendedAt: null,
          suspendReason: null,
        },
      });
  }

  return c.json({ question: null, result: { score, passed, total, correct } });
});

/**
 * POST /api/exam/:assignmentId/submit  body { grade, reason? }
 *
 * Self-scoped: another user's (or a non-exam) assignment is the same 404 as
 * a missing one. Writes golden_results(context='exam', correct = grade
 * matches the golden task) and bumps golden_tasks.use_count; pairs,
 * gold_labels and judgments are never touched. The response is always
 * `{ result: 'recorded' }` — per-question correctness is never revealed
 * (anti-probing); the score comes out only via exam/next. Duplicate
 * submissions are a 409 `already_submitted`, enforced atomically by the
 * conditional UPDATE below.
 */
app.post("/exam/:assignmentId/submit", async (c) => {
  const db = dbFor(c);
  const assignmentId = c.req.param("assignmentId") ?? "";
  const userId = c.get("session").userId;

  const rows = await db
    .select({
      assignment: assignments,
      task: goldenTasks,
      gradingConfig: projects.gradingConfig,
    })
    .from(assignments)
    .innerJoin(goldenTasks, eq(assignments.goldenTaskId, goldenTasks.id))
    .innerJoin(projects, eq(goldenTasks.projectId, projects.id))
    .where(eq(assignments.id, assignmentId))
    .limit(1);
  const ctx = rows[0];
  if (!ctx || ctx.assignment.kind !== "exam" || ctx.assignment.userId !== userId) {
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
  const payload = (body ?? {}) as { grade?: unknown };

  const grade = validateGrade(payload.grade, parseLevels(ctx.gradingConfig));
  if (grade === null) {
    return c.json({ error: "invalid_grade" }, 400);
  }

  // Atomic claim: the UPDATE only takes effect while the row is still
  // 'assigned' for this user, so a duplicate (or racing) submission changes
  // 0 rows and never reaches the golden_results INSERT.
  const claim = await db.run(sql`
    UPDATE "assignments" SET status = 'submitted', submitted_at = unixepoch()
    WHERE id = ${assignmentId} AND user_id = ${userId} AND status = 'assigned'
  `);
  if (claim.meta.changes === 0) {
    const current = await db
      .select({ status: assignments.status })
      .from(assignments)
      .where(eq(assignments.id, assignmentId))
      .limit(1);
    if (current[0]?.status === "submitted") {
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
    context: "exam",
  });
  await db
    .update(goldenTasks)
    .set({ useCount: sql`${goldenTasks.useCount} + 1` })
    .where(eq(goldenTasks.id, ctx.task.id));

  return c.json({ result: "recorded" });
});

export default app;
