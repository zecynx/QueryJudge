import { and, asc, eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { auditLog } from "../audit/log";
import { goldLabels, projects, queries } from "../db/schema";
import { buildProjectExport, exportLimits } from "../export/project-export";
import { buildTar } from "../export/tar";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { csvCell } from "./performance";
import { dbFor } from "../runtime/context";

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Both endpoints 404 on cross-tenant and unknown project ids alike —
 * cross-tenant access is indistinguishable from a missing row. */
async function ownsProject(c: Context<TenantAppEnv>): Promise<boolean> {
  const db = dbFor(c);
  const owned = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.id, c.req.param("id") ?? ""),
        eq(projects.tenantId, c.get("tenantId")),
      ),
    )
    .limit(1);
  return owned.length > 0;
}

async function gzip(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data.buffer as ArrayBuffer])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Full project export (M8, §1 anti-goal #1, §8), PM/admin only.
 *
 * GET /api/projects/:id/export
 *
 * Synchronously builds a tar.gz of every project entity (one JSONL file per
 * entity, plus manifest.json) — see src/export/project-export.ts for the
 * entity list and the credential-handling rules. The pre-gzip archive size
 * is capped at exportLimits.maxBytes (20MB); larger projects get 413
 * `export_too_large` (async R2 export is parked in the backlog). Successful
 * exports write an `export.project` audit row with the entity counts.
 */
app.get(
  "/projects/:id/export",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    if (!(await ownsProject(c))) {
      return c.json({ error: "not_found" }, 404);
    }
    const projectId = c.req.param("id") ?? "";
    const db = dbFor(c);

    const { files, counts } = await buildProjectExport(db, projectId);
    const tar = buildTar(files);
    if (tar.byteLength > exportLimits.maxBytes) {
      return c.json({ error: "export_too_large" }, 413);
    }
    const gzipped = await gzip(tar);

    await auditLog(db, {
      tenantId: c.get("tenantId"),
      projectId,
      userId: c.get("session").userId,
      action: "export.project",
      entity: "project",
      entityId: projectId,
      detail: { entities: counts },
    });

    return c.body(gzipped, 200, {
      "Content-Type": "application/gzip",
      "Content-Disposition": 'attachment; filename="export.tar.gz"',
    });
  },
);

/**
 * Active gold labels as CSV (M8, §8) — any authenticated tenant user.
 *
 * GET /api/projects/:id/labels.csv
 *
 * UTF-8 with BOM; columns query_text, product_id, grade, source, version,
 * updated_at (ISO); cells follow the same escaping standard as the
 * performance export (csvCell, including the formula-injection guard).
 * Writes an `export.labels` audit row with the exported row count.
 */
app.get("/projects/:id/labels.csv", async (c) => {
  if (!(await ownsProject(c))) {
    return c.json({ error: "not_found" }, 404);
  }
  const projectId = c.req.param("id") ?? "";
  const db = dbFor(c);

  const rows = await db
    .select({
      queryText: queries.text,
      productId: goldLabels.productId,
      grade: goldLabels.grade,
      source: goldLabels.source,
      version: goldLabels.version,
      updatedAt: goldLabels.updatedAt,
    })
    .from(goldLabels)
    .innerJoin(queries, eq(goldLabels.queryId, queries.id))
    .where(and(eq(goldLabels.projectId, projectId), eq(goldLabels.active, 1)))
    .orderBy(asc(queries.text), asc(goldLabels.productId));

  const lines = ["query_text,product_id,grade,source,version,updated_at"];
  for (const row of rows) {
    lines.push(
      [
        csvCell(row.queryText),
        csvCell(row.productId),
        String(row.grade),
        csvCell(row.source),
        String(row.version),
        row.updatedAt.toISOString(),
      ].join(","),
    );
  }

  await auditLog(db, {
    tenantId: c.get("tenantId"),
    projectId,
    userId: c.get("session").userId,
    action: "export.labels",
    entity: "project",
    entityId: projectId,
    detail: { rows: rows.length },
  });

  // UTF-8 BOM so spreadsheet apps open the export with the right encoding.
  return c.body(`\uFEFF${lines.join("\n")}\n`, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="labels.csv"',
  });
});

export default app;
