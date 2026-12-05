import { and, count, desc, eq, gte, lte, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { auditLogs, projects } from "@queryjudge/core/db/schema";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type AuditLogRow = typeof auditLogs.$inferSelect;

const PAGE_SIZE = 50;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Parses a unix-seconds query param; missing or malformed values disable
 *  the filter (the endpoint stays lenient — filters are optional). */
function parseUnixSeconds(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}

function serialize(row: AuditLogRow) {
  return {
    id: row.id,
    project_id: row.projectId,
    user_id: row.userId,
    action: row.action,
    entity: row.entity,
    entity_id: row.entityId,
    detail: row.detail === null ? null : (JSON.parse(row.detail) as unknown),
    created_at: row.createdAt,
  };
}

/**
 * GET /api/projects/:id/audit-logs  (tenant_admin / project_manager)
 *
 * Paginated audit trail for one project, newest first. Filters: action
 * (exact), entity (exact), from/to (unix seconds, inclusive, on
 * created_at). `page` starts at 1 with PAGE_SIZE rows per page; a page
 * beyond the end returns an empty logs array. Cross-tenant project ids are
 * indistinguishable from missing rows (404), matching every other route.
 */
app.get(
  "/projects/:id/audit-logs",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const owned = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
      .limit(1);
    if (owned.length === 0) {
      return c.json({ error: "not_found" }, 404);
    }

    const action = c.req.query("action");
    const entity = c.req.query("entity");
    const from = parseUnixSeconds(c.req.query("from"));
    const to = parseUnixSeconds(c.req.query("to"));
    const rawPage = Number.parseInt(c.req.query("page") ?? "1", 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const conditions: SQL[] = [
      eq(auditLogs.tenantId, tenantId),
      eq(auditLogs.projectId, projectId),
    ];
    if (action !== undefined && action !== "") {
      conditions.push(eq(auditLogs.action, action));
    }
    if (entity !== undefined && entity !== "") {
      conditions.push(eq(auditLogs.entity, entity));
    }
    if (from !== null) {
      conditions.push(gte(auditLogs.createdAt, new Date(from * 1000)));
    }
    if (to !== null) {
      conditions.push(lte(auditLogs.createdAt, new Date(to * 1000)));
    }
    const where = and(...conditions);

    const totalRows = await db
      .select({ n: count() })
      .from(auditLogs)
      .where(where);
    const total = totalRows[0].n;
    const pages = Math.ceil(total / PAGE_SIZE);

    const rows = await db
      .select()
      .from(auditLogs)
      .where(where)
      // id tiebreak keeps pagination stable within the same second.
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE);

    return c.json({ logs: rows.map(serialize), total, page, pages });
  },
);

export default app;
