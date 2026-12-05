import { and, asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { auditLog } from "../audit/log";
import { createDb } from "../db/client";
import {
  evalRounds,
  goldLabels,
  goldenTasks,
  pairs,
  productSnapshots,
  projects,
  queries,
} from "../db/schema";
import { parseLevels, validateGrade } from "../judging/grading";
import { jsonColumn } from "../judging/json";
import { requireAuth, requireRole } from "../middleware/auth";
import { demoGuard } from "../middleware/demo-guard";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = ReturnType<typeof createDb>;
type Project = typeof projects.$inferSelect;
type GoldenTask = typeof goldenTasks.$inferSelect;
type Snapshot = typeof productSnapshots.$inferSelect;

// Product-id IN-list chunks stay well under D1's 100-bound-variable cap.
const PRODUCT_ID_CHUNK_SIZE = 90;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Loads the project scoped to the caller's tenant; cross-tenant ids are
 * indistinguishable from missing rows (404), matching queries.ts. */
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

/** Latest snapshot per product (by captured_at, id as tiebreak — the same
 * ordering rule as the invalidation queue) for the given products of one
 * project. Products without any snapshot are simply absent from the map. */
async function latestSnapshots(
  db: Db,
  projectId: string,
  productIds: string[],
): Promise<Map<string, Snapshot>> {
  const latest = new Map<string, Snapshot>();
  const unique = [...new Set(productIds)];
  for (let i = 0; i < unique.length; i += PRODUCT_ID_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + PRODUCT_ID_CHUNK_SIZE);
    const rows = await db
      .select()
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
  return latest;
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

function serializeTask(
  task: GoldenTask,
  queryText: string,
  snapshot: Snapshot | null,
) {
  return {
    id: task.id,
    query_text: queryText,
    product: serializeProduct(snapshot),
    grade: task.grade,
    rationale: task.rationale,
    use_count: task.useCount,
    active: task.active === 1,
    created_at: task.createdAt,
  };
}

/** Serializes one task with its query text and latest product snapshot. */
async function serializeOne(db: Db, task: GoldenTask) {
  const queryRows = await db
    .select({ text: queries.text })
    .from(queries)
    .where(eq(queries.id, task.queryId))
    .limit(1);
  const snapshots = await latestSnapshots(db, task.projectId, [task.productId]);
  return serializeTask(
    task,
    queryRows[0]?.text ?? "",
    snapshots.get(task.productId) ?? null,
  );
}

async function readBody(c: {
  req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown>> {
  let raw: unknown = null;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

/**
 * Golden task bank management (M4).
 *
 * GET /api/projects/:id/golden-tasks  (tenant_admin / project_manager)
 *
 * Lists the project's whole bank (active and delisted — delisting is the
 * only "delete", keeping golden_results references intact). Each item
 * carries the query text (joined via query_id) and the product info taken
 * from the project's most recently captured snapshot of that product;
 * manually entered products without any snapshot serialize as
 * `product: null`.
 */
app.get("/", requireRole("tenant_admin", "project_manager"), async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }

  const rows = await db
    .select({ task: goldenTasks, queryText: queries.text })
    .from(goldenTasks)
    .innerJoin(queries, eq(goldenTasks.queryId, queries.id))
    .where(eq(goldenTasks.projectId, projectId))
    .orderBy(asc(goldenTasks.createdAt), asc(goldenTasks.id));

  const snapshots = await latestSnapshots(
    db,
    projectId,
    rows.map((r) => r.task.productId),
  );
  return c.json({
    items: rows.map((r) =>
      serializeTask(r.task, r.queryText, snapshots.get(r.task.productId) ?? null),
    ),
  });
});

/**
 * POST /api/projects/:id/golden-tasks  (tenant_admin / project_manager)
 *
 * Two body variants:
 *
 * - manual: `{ query_id, product_id, grade, rationale }` — the query must
 *   belong to this project (else 404); grade is validated against the
 *   project's grading levels (`invalid_grade`);
 * - from a finalized pair: `{ from_pair_id, rationale }` — the pair must
 *   belong to this project (else 404), be finalized, and still have an
 *   active gold label; query/product/grade are derived from the pair and
 *   its label. Anything else is a 409 `pair_not_finalized`.
 *
 * `rationale` is required (non-blank) for both variants
 * (`rationale_required`).
 */
app.post("/", requireRole("tenant_admin", "project_manager"), async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  const project = await findOwningProject(db, projectId, tenantId);
  if (!project) {
    return c.json({ error: "not_found" }, 404);
  }

  const body = await readBody(c);
  const rationale =
    typeof body.rationale === "string" ? body.rationale.trim() : "";
  if (rationale === "") {
    return c.json({ error: "rationale_required" }, 400);
  }

  let queryId: string;
  let productId: string;
  let grade: number;

  if (typeof body.from_pair_id === "string" && body.from_pair_id.trim() !== "") {
    const pairId = body.from_pair_id.trim();
    // Pairs carry no project_id; resolve it through the owning round. A
    // pair of another project (or tenant) is the same 404 as a missing one.
    const pairRows = await db
      .select({ pair: pairs, projectId: evalRounds.projectId })
      .from(pairs)
      .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
      .where(eq(pairs.id, pairId))
      .limit(1);
    const found = pairRows[0];
    if (!found || found.projectId !== projectId) {
      return c.json({ error: "not_found" }, 404);
    }
    if (found.pair.status !== "finalized") {
      return c.json({ error: "pair_not_finalized" }, 409);
    }
    const labelRows = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.projectId, projectId),
          eq(goldLabels.queryId, found.pair.queryId),
          eq(goldLabels.productId, found.pair.productId),
          eq(goldLabels.active, 1),
        ),
      )
      .limit(1);
    const label = labelRows[0];
    if (!label) {
      return c.json({ error: "pair_not_finalized" }, 409);
    }
    queryId = found.pair.queryId;
    productId = found.pair.productId;
    grade = label.grade;
  } else {
    if (
      typeof body.query_id !== "string" ||
      body.query_id === "" ||
      typeof body.product_id !== "string" ||
      body.product_id === ""
    ) {
      return c.json({ error: "invalid_request" }, 400);
    }
    const parsed = validateGrade(body.grade, parseLevels(project.gradingConfig));
    if (parsed === null) {
      return c.json({ error: "invalid_grade" }, 400);
    }
    queryId = body.query_id;
    productId = body.product_id;
    grade = parsed;
    const queryRows = await db
      .select({ id: queries.id })
      .from(queries)
      .where(and(eq(queries.id, queryId), eq(queries.projectId, projectId)))
      .limit(1);
    if (queryRows.length === 0) {
      return c.json({ error: "not_found" }, 404);
    }
  }

  const task: GoldenTask = {
    id: crypto.randomUUID(),
    projectId,
    queryId,
    productId,
    grade,
    rationale,
    useCount: 0,
    active: 1,
    createdAt: new Date(),
  };
  await db.insert(goldenTasks).values(task);
  await auditLog(db, {
    tenantId,
    projectId,
    userId: c.get("session").userId,
    action: "golden_task.create",
    entity: "golden_task",
    entityId: task.id,
    detail: { query_id: queryId, product_id: productId, grade },
  });
  return c.json(await serializeOne(db, task), 201);
});

/**
 * PATCH /api/projects/:id/golden-tasks/:tid  (tenant_admin / project_manager)
 * body { active?: boolean, rationale?: string }
 *
 * Updates the rationale and/or delists-relists the task. There is no
 * DELETE: delisting (active=false) keeps the row so existing
 * golden_results references stay intact. At least one field is required
 * (`invalid_request`); a blank rationale is `rationale_required`.
 */
app.patch(
  "/:tid",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const taskId = c.req.param("tid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const rows = await db
      .select()
      .from(goldenTasks)
      .where(and(eq(goldenTasks.id, taskId), eq(goldenTasks.projectId, projectId)))
      .limit(1);
    const task = rows[0];
    if (!task) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = await readBody(c);
    const patch: Partial<GoldenTask> = {};
    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") {
        return c.json({ error: "invalid_request" }, 400);
      }
      patch.active = body.active ? 1 : 0;
    }
    if (body.rationale !== undefined) {
      if (typeof body.rationale !== "string" || body.rationale.trim() === "") {
        return c.json({ error: "rationale_required" }, 400);
      }
      patch.rationale = body.rationale.trim();
    }
    if (patch.active === undefined && patch.rationale === undefined) {
      return c.json({ error: "invalid_request" }, 400);
    }

    await db.update(goldenTasks).set(patch).where(eq(goldenTasks.id, taskId));
    // Only an actual active → delisted transition is audited; rationale
    // edits and re-listing are not in the §11 action list.
    if (patch.active === 0 && task.active === 1) {
      await auditLog(db, {
        tenantId,
        projectId,
        userId: c.get("session").userId,
        action: "golden_task.deactivate",
        entity: "golden_task",
        entityId: taskId,
        detail: { active: false },
      });
    }
    const updated = await db
      .select()
      .from(goldenTasks)
      .where(eq(goldenTasks.id, taskId))
      .limit(1);
    return c.json(await serializeOne(db, updated[0]));
  },
);

export default app;
