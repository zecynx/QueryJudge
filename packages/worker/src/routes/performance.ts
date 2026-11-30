import { and, eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createDb } from "../db/client";
import { evalRounds, projects } from "../db/schema";
import {
  computePerformance,
  type PerformanceReport,
} from "../judging/performance";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Parses a unix-seconds query param; missing or malformed values disable
 * the filter (the endpoint stays lenient — same convention as the M8
 * audit-logs endpoint). */
function parseUnixSeconds(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (!/^\d+$/.test(raw)) return undefined;
  return Number(raw);
}

interface PerformanceParams {
  from?: number;
  to?: number;
  roundId?: string;
}

/**
 * Shared gate for both performance endpoints. The project must belong to
 * the caller's tenant (cross-tenant ids are indistinguishable from missing
 * rows), and an optional round_id filter must name a round of THIS project
 * — anything else (another project's round, an unknown id) fails the same
 * way. Returns null when the handler should answer 404 `not_found`.
 */
async function resolveFilter(
  c: Context<TenantAppEnv>,
): Promise<PerformanceParams | null> {
  const db = createDb(c.env);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  const owned = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
    .limit(1);
  if (owned.length === 0) {
    return null;
  }

  const filter: PerformanceParams = {
    from: parseUnixSeconds(c.req.query("from")),
    to: parseUnixSeconds(c.req.query("to")),
  };
  const roundId = c.req.query("round_id");
  if (roundId !== undefined && roundId !== "") {
    const round = await db
      .select({ id: evalRounds.id })
      .from(evalRounds)
      .where(and(eq(evalRounds.id, roundId), eq(evalRounds.projectId, projectId)))
      .limit(1);
    if (round.length === 0) {
      return null;
    }
    filter.roundId = roundId;
  }
  return filter;
}

/**
 * Project performance report (M8, §6.4), PM/admin only.
 *
 * GET /api/projects/:id/performance?from=&to=&round_id=
 *
 * Real-time three-perspective report (raters / arbitrators / llm_judges) —
 * see src/judging/performance.ts for the metric definitions and the exact
 * from/to/round_id filter semantics. Rates are null when their denominator
 * is 0.
 */
app.get(
  "/projects/:id/performance",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const filter = await resolveFilter(c);
    if (!filter) {
      return c.json({ error: "not_found" }, 404);
    }

    const db = createDb(c.env);
    const report = await computePerformance(db, c.req.param("id") ?? "", filter);
    return c.json(report);
  },
);

/** CSV cell escaping: quote when the value carries a comma, quote, or
 * line break; inner quotes are doubled. Also prefix a leading apostrophe
 * when the trimmed value starts with a formula metacharacter (`=`, `+`,
 * `-`, `@`) so spreadsheet apps treat the cell as text instead of
 * executing it as a formula. Exported for the labels.csv export (M8),
 * which follows the same standard. */
export function csvCell(value: string): string {
  const escaped = /^[=+\-@]/.test(value.trim()) ? `'${value}` : value;
  return /[",\n\r]/.test(escaped) ? `"${escaped.replace(/"/g, '""')}"` : escaped;
}

/** Rates (and daily_avg) render with 3 decimals; null renders empty. */
function csvNumber(value: number | null): string {
  return value === null ? "" : value.toFixed(3);
}

function toCsv(report: PerformanceReport): string {
  const lines: string[] = [];
  lines.push("RATERS");
  lines.push(
    "user_id,name,completed,daily_avg,agreement_rate,overturned_rate,resample_overturned_rate,golden_accuracy",
  );
  for (const r of report.raters) {
    lines.push(
      [
        csvCell(r.user_id),
        csvCell(r.name),
        String(r.completed),
        csvNumber(r.daily_avg),
        csvNumber(r.agreement_rate),
        csvNumber(r.overturned_rate),
        csvNumber(r.resample_overturned_rate),
        csvNumber(r.golden_accuracy),
      ].join(","),
    );
  }
  lines.push("ARBITRATORS");
  lines.push("user_id,name,arbitrated,upheld_rate");
  for (const r of report.arbitrators) {
    lines.push(
      [
        csvCell(r.user_id),
        csvCell(r.name),
        String(r.arbitrated),
        csvNumber(r.upheld_rate),
      ].join(","),
    );
  }
  lines.push("LLM_JUDGES");
  lines.push("llm_config_id,name,model,judged,overturned_rate,final_agreement_rate");
  for (const r of report.llm_judges) {
    lines.push(
      [
        csvCell(r.llm_config_id),
        csvCell(r.name),
        csvCell(r.model),
        String(r.judged),
        csvNumber(r.overturned_rate),
        csvNumber(r.final_agreement_rate),
      ].join(","),
    );
  }
  // UTF-8 BOM so spreadsheet apps open the export with the right encoding.
  return `\uFEFF${lines.join("\n")}\n`;
}

/**
 * CSV export of the same report (M8, §6.4), PM/admin only.
 *
 * GET /api/projects/:id/performance.csv?from=&to=&round_id=
 *
 * UTF-8 with BOM; three sections introduced by RATERS / ARBITRATORS /
 * LLM_JUDGES title rows; rates at 3 decimals; null renders as an empty
 * cell.
 */
app.get(
  "/projects/:id/performance.csv",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const filter = await resolveFilter(c);
    if (!filter) {
      return c.json({ error: "not_found" }, 404);
    }

    const db = createDb(c.env);
    const report = await computePerformance(db, c.req.param("id") ?? "", filter);
    return c.body(toCsv(report), 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="performance.csv"',
    });
  },
);

export default app;
