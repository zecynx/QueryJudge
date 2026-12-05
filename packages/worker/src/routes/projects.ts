import { zValidator } from "../validation";
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { auditLog } from "../audit/log";
import { memberships, projects } from "../db/schema";
import { unitOfWork } from "../db/unit-of-work";
import { requireAuth, requireRole } from "../middleware/auth";
import { demoGuard } from "../middleware/demo-guard";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Project = typeof projects.$inferSelect;

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
});

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    gradingConfig: z.record(z.string(), z.unknown()).optional(),
    fingerprintFields: z.array(z.string()).optional(),
    dispatchConfig: z.record(z.string(), z.unknown()).optional(),
    qcConfig: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

function serialize(row: Project) {
  return {
    id: row.id,
    name: row.name,
    gradingConfig: JSON.parse(row.gradingConfig),
    fingerprintFields: JSON.parse(row.fingerprintFields),
    dispatchConfig: JSON.parse(row.dispatchConfig),
    qcConfig: JSON.parse(row.qcConfig),
    createdAt: row.createdAt,
  };
}

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

app.get("/", async (c) => {
  const db = dbFor(c);
  const rows = await db
    .select()
    .from(projects)
    .where(eq(projects.tenantId, c.get("tenantId")))
    .orderBy(asc(projects.createdAt), asc(projects.id));
  return c.json({ projects: rows.map(serialize) });
});

app.post(
  "/",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", createSchema),
  async (c) => {
    const { name } = c.req.valid("json");
    const db = dbFor(c);

    const row: Project = {
      id: crypto.randomUUID(),
      tenantId: c.get("tenantId"),
      name,
      gradingConfig: '{"levels":4}',
      fingerprintFields: '["title","category","image_url","price"]',
      dispatchConfig: "{}",
      qcConfig: "{}",
      createdAt: new Date(),
    };
    await db.insert(projects).values(row);
    return c.json(serialize(row), 201);
  },
);

app.get("/:id", async (c) => {
  const db = dbFor(c);
  const rows = await db
    .select()
    .from(projects)
    .where(
      and(eq(projects.id, c.req.param("id")), eq(projects.tenantId, c.get("tenantId"))),
    );
  const row = rows[0];
  if (!row) {
    return c.json({ error: "not_found" }, 404);
  }
  return c.json(serialize(row));
});

app.patch(
  "/:id",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  zValidator("json", patchSchema),
  async (c) => {
    const db = dbFor(c);
    const id = c.req.param("id");
    const tenantId = c.get("tenantId");

    const existing = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)));
    if (existing.length === 0) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = c.req.valid("json");
    const patch: Partial<Project> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.gradingConfig !== undefined)
      patch.gradingConfig = JSON.stringify(body.gradingConfig);
    if (body.fingerprintFields !== undefined)
      patch.fingerprintFields = JSON.stringify(body.fingerprintFields);
    if (body.dispatchConfig !== undefined)
      patch.dispatchConfig = JSON.stringify(body.dispatchConfig);
    if (body.qcConfig !== undefined) patch.qcConfig = JSON.stringify(body.qcConfig);

    await db.update(projects).set(patch).where(eq(projects.id, id));

    await auditLog(db, {
      tenantId,
      projectId: id,
      userId: c.get("session").userId,
      action: "project.update",
      entity: "project",
      entityId: id,
      detail: { fields: Object.keys(body) },
    });

    const rows = await db.select().from(projects).where(eq(projects.id, id));
    return c.json(serialize(rows[0]));
  },
);

app.delete("/:id", requireRole("tenant_admin", "project_manager"), demoGuard, async (c) => {
  const db = dbFor(c);
  const id = c.req.param("id");
  const tenantId = c.get("tenantId");

  const existing = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  if (existing.length === 0) {
    return c.json({ error: "not_found" }, 404);
  }

  await unitOfWork(db, (tx) => [
    tx.delete(memberships).where(
      and(eq(memberships.projectId, id), eq(memberships.tenantId, tenantId)),
    ),
    tx.delete(projects).where(and(eq(projects.id, id), eq(projects.tenantId, tenantId))),
  ]);
  return c.body(null, 204);
});

export default app;
