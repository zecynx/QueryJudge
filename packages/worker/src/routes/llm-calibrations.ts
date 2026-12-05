// Golden-task calibration reads (M7 Task 8): per-config calibration runs
// score an LLM config against the project's active golden tasks so PMs can
// compare models (§6.3). The trigger endpoint (POST) lives with the config
// routes in llm-configs.ts; this file serves the read side.
//
// - GET /api/projects/:id/llm-calibrations → run list joined with the config
//   name; total/done/correct are aggregated from the items and accuracy is
//   computed on read (correct/total, null when total is 0). `done` counts
//   terminal items (done OR failed), so done === total exactly when the run
//   has finished. The stored calibration summary (weighted kappa, ECE,
//   confidence gate) is serialized alongside.
// - GET /api/projects/:id/llm-calibrations/:rid → the run plus per-item
//   detail (query text, product title, expected/llm grades, correct, reason,
//   status, error) and the per-expected-grade accuracy array.

import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import {
  goldenTasks,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  productSnapshots,
  projects,
  queries,
} from "../db/schema";
import { STALE_PENDING_MINUTES } from "../judging/retry-policy";
import { perGradeAccuracy } from "../llm/calibration-metrics";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor, services } from "../runtime/context";

type Db = ReturnType<typeof createDb>;
type Run = typeof llmCalibrationRuns.$inferSelect;

// inArray bind cap (plus the project/status binds), same arithmetic as
// golden.ts.
const PRODUCT_ID_CHUNK_SIZE = 90;
const RUN_ID_CHUNK_SIZE = 90;
// Queue sendBatch accepts at most 100 messages per call.
const RETRY_SEND_CHUNK_SIZE = 100;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Confirms the project belongs to the caller's tenant; cross-tenant ids
 * are indistinguishable from missing rows (404), matching llm-configs.ts. */
async function findOwningProject(
  db: Db,
  id: string,
  tenantId: string,
): Promise<{ id: string } | null> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows[0] ?? null;
}

interface RunAggregate {
  total: number;
  done: number;
  correct: number;
}

/** Aggregates item counts per run: total items, terminal (non-pending)
 *  items, and correct answers. Runs without items are simply absent. */
async function runAggregates(
  db: Db,
  runIds: string[],
): Promise<Map<string, RunAggregate>> {
  const map = new Map<string, RunAggregate>();
  for (let i = 0; i < runIds.length; i += RUN_ID_CHUNK_SIZE) {
    const chunk = runIds.slice(i, i + RUN_ID_CHUNK_SIZE);
    const rows = await db
      .select({
        runId: llmCalibrationItems.runId,
        total: sql<number>`count(*)`,
        done: sql<number>`sum(case when ${llmCalibrationItems.status} != 'pending' then 1 else 0 end)`,
        correct: sql<number>`sum(case when ${llmCalibrationItems.correct} = 1 then 1 else 0 end)`,
      })
      .from(llmCalibrationItems)
      .where(inArray(llmCalibrationItems.runId, chunk))
      .groupBy(llmCalibrationItems.runId);
    for (const row of rows) {
      map.set(row.runId, {
        total: Number(row.total),
        done: Number(row.done),
        correct: Number(row.correct),
      });
    }
  }
  return map;
}

function serializeRun(run: Run, configName: string, agg?: RunAggregate) {
  const total = agg?.total ?? 0;
  const done = agg?.done ?? 0;
  const correct = agg?.correct ?? 0;
  return {
    id: run.id,
    llm_config_id: run.llmConfigId,
    config_name: configName,
    model: run.model,
    status: run.status,
    prompt_version: run.promptVersion,
    total,
    done,
    correct,
    accuracy: total === 0 ? null : correct / total,
    kappa: run.kappa,
    ece: run.ece,
    confidence_gate: run.confidenceGate,
    created_at: run.createdAt,
  };
}

/** Latest snapshot title per product (by captured_at, id as tiebreak — the
 *  same ordering rule as golden.ts) for the given products of one project.
 *  Products without any snapshot are simply absent from the map. */
async function latestSnapshotTitles(
  db: Db,
  projectId: string,
  productIds: string[],
): Promise<Map<string, string>> {
  const latest = new Map<
    string,
    { title: string; capturedAt: Date; id: string }
  >();
  const unique = [...new Set(productIds)];
  for (let i = 0; i < unique.length; i += PRODUCT_ID_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + PRODUCT_ID_CHUNK_SIZE);
    const rows = await db
      .select({
        productId: productSnapshots.productId,
        title: productSnapshots.title,
        capturedAt: productSnapshots.capturedAt,
        id: productSnapshots.id,
      })
      .from(productSnapshots)
      .where(
        and(
          eq(productSnapshots.projectId, projectId),
          inArray(productSnapshots.productId, chunk),
        ),
      );
    for (const snap of rows) {
      const kept = latest.get(snap.productId);
      if (
        !kept ||
        snap.capturedAt.getTime() > kept.capturedAt.getTime() ||
        (snap.capturedAt.getTime() === kept.capturedAt.getTime() &&
          snap.id > kept.id)
      ) {
        latest.set(snap.productId, snap);
      }
    }
  }
  return new Map([...latest].map(([productId, snap]) => [productId, snap.title]));
}

/** GET / — the project's calibration runs, newest first, joined with the
 *  config name for per-model comparison. Readable by PM/admin (the run
 *  reasons and model comparison are management data, like the golden bank). */
app.get("/", requireRole("tenant_admin", "project_manager"), async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }

  const rows = await db
    .select({ run: llmCalibrationRuns, configName: llmConfigs.name })
    .from(llmCalibrationRuns)
    .innerJoin(llmConfigs, eq(llmCalibrationRuns.llmConfigId, llmConfigs.id))
    .where(eq(llmCalibrationRuns.projectId, projectId))
    .orderBy(desc(llmCalibrationRuns.createdAt), desc(llmCalibrationRuns.id));
  const aggregates = await runAggregates(
    db,
    rows.map((r) => r.run.id),
  );
  return c.json({
    runs: rows.map((r) =>
      serializeRun(r.run, r.configName, aggregates.get(r.run.id)),
    ),
  });
});

/** POST /:rid/retry — recover a running calibration whose queue dispatch or
 * consumption was interrupted. Failed items and pending items stranded past
 * STALE_PENDING_MINUTES are reset (attempts=0, error=null) and redispatched.
 * The queue check happens before any reset so a missing binding cannot make
 * the run less recoverable. A done run is immutable (409 run_not_retryable). */
app.post(
  "/:rid/retry",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const rid = c.req.param("rid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }
    const runRows = await db
      .select({ id: llmCalibrationRuns.id, status: llmCalibrationRuns.status })
      .from(llmCalibrationRuns)
      .where(
        and(
          eq(llmCalibrationRuns.id, rid),
          eq(llmCalibrationRuns.projectId, projectId),
        ),
      )
      .limit(1);
    const run = runRows[0];
    if (!run) {
      return c.json({ error: "not_found" }, 404);
    }
    if (run.status === "done") {
      return c.json({ error: "run_not_retryable" }, 409);
    }

    const staleBefore = new Date(Date.now() - STALE_PENDING_MINUTES * 60_000);
    const retryable = await db
      .select({
        id: llmCalibrationItems.id,
        goldenTaskId: llmCalibrationItems.goldenTaskId,
      })
      .from(llmCalibrationItems)
      .where(
        and(
          eq(llmCalibrationItems.runId, rid),
          or(
            eq(llmCalibrationItems.status, "failed"),
            and(
              eq(llmCalibrationItems.status, "pending"),
              lt(llmCalibrationItems.updatedAt, staleBefore),
            ),
          ),
        ),
      );
    if (retryable.length === 0) {
      return c.json({ retried: 0 });
    }

    const queue = services(c).queues.llmAnnotate;
    if (!queue) {
      return c.json({ error: "queue_not_configured" }, 503);
    }

    const now = new Date();
    for (const item of retryable) {
      await db
        .update(llmCalibrationItems)
        .set({
          status: "pending",
          attempts: 0,
          error: null,
          updatedAt: now,
        })
        .where(eq(llmCalibrationItems.id, item.id));
    }
    const messages = retryable.map((item) => ({
      body: {
        kind: "golden" as const,
        run_id: rid,
        golden_task_id: item.goldenTaskId,
      },
    }));
    for (let i = 0; i < messages.length; i += RETRY_SEND_CHUNK_SIZE) {
      await queue.sendBatch(messages.slice(i, i + RETRY_SEND_CHUNK_SIZE));
    }

    return c.json({ retried: retryable.length });
  },
);

/** GET /:rid — one run plus its item detail. A run of another project (or
 *  tenant) is the same 404 as a missing one. */
app.get(
  "/:rid",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const rid = c.req.param("rid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const runRows = await db
      .select({ run: llmCalibrationRuns, configName: llmConfigs.name })
      .from(llmCalibrationRuns)
      .innerJoin(llmConfigs, eq(llmCalibrationRuns.llmConfigId, llmConfigs.id))
      .where(
        and(
          eq(llmCalibrationRuns.id, rid),
          eq(llmCalibrationRuns.projectId, projectId),
        ),
      )
      .limit(1);
    const found = runRows[0];
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }

    const items = await db
      .select({
        item: llmCalibrationItems,
        queryText: queries.text,
        productId: goldenTasks.productId,
      })
      .from(llmCalibrationItems)
      .innerJoin(goldenTasks, eq(llmCalibrationItems.goldenTaskId, goldenTasks.id))
      .innerJoin(queries, eq(goldenTasks.queryId, queries.id))
      .where(eq(llmCalibrationItems.runId, rid))
      .orderBy(asc(llmCalibrationItems.createdAt), asc(llmCalibrationItems.id));

    const titles = await latestSnapshotTitles(
      db,
      projectId,
      items.map((r) => r.productId),
    );

    let done = 0;
    let correct = 0;
    for (const { item } of items) {
      if (item.status !== "pending") done += 1;
      if (item.correct === 1) correct += 1;
    }
    const perGrade = perGradeAccuracy(
      items.map(({ item }) => ({
        expectedGrade: item.expectedGrade,
        correct: item.correct,
      })),
    );

    return c.json({
      run: serializeRun(found.run, found.configName, {
        total: items.length,
        done,
        correct,
      }),
      items: items.map(({ item, queryText, productId }) => ({
        id: item.id,
        golden_task_id: item.goldenTaskId,
        query_text: queryText,
        product_title: titles.get(productId) ?? null,
        expected_grade: item.expectedGrade,
        llm_grade: item.llmGrade,
        correct: item.correct === null ? null : item.correct === 1,
        reason: item.reason,
        status: item.status,
        error: item.error,
      })),
      per_grade: perGrade,
    });
  },
);

export default app;
