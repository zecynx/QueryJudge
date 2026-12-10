import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Database } from "../db/database";
import { evalRounds, projects } from "../db/schema";
import { listProjectRounds } from "./rounds";
import { computeDashboardHealth, listProjectLlmConfigs } from "../dashboard/health";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = Database;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

async function ownsProject(db: Db, projectId: string, tenantId: string): Promise<boolean> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0;
}

interface FocusCandidate {
  id: string;
  status: string;
  createdAt: unknown;
}

/** Active rounds win, then the newest draft, then the newest round overall.
 *  A latest draft must never steal the focus from a running evaluation.
 *  Timestamps are compared as values so SQLite dates and ISO strings both
 *  work. */
export function pickDashboardFocus<T extends FocusCandidate>(
  rounds: readonly T[],
): T | null {
  if (rounds.length === 0) return null;
  const time = (round: T) => {
    const value = new Date(round.createdAt as string | number | Date).getTime();
    return Number.isFinite(value) ? value : 0;
  };
  const newestFirst = (a: T, b: T) => time(b) - time(a) || (a.id < b.id ? 1 : -1);
  const active = rounds
    .filter((round) => ["rating", "arbitrating", "collecting"].includes(round.status))
    .sort(newestFirst);
  if (active.length > 0) return active[0] ?? null;
  const drafts = rounds.filter((round) => round.status === "draft").sort(newestFirst);
  if (drafts.length > 0) return drafts[0] ?? null;
  return [...rounds].sort(newestFirst)[0] ?? null;
}

app.get(
  "/projects/:id/dashboard",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await ownsProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const rounds = await listProjectRounds(db, projectId, true);
    const focus = pickDashboardFocus(rounds);
    const focusRow = focus
      ? (
          await db
            .select()
            .from(evalRounds)
            .where(eq(evalRounds.id, focus.id))
            .limit(1)
        )[0] ?? null
      : null;
    const [health, llmConfigs] = await Promise.all([
      focusRow ? computeDashboardHealth(db, focusRow) : Promise.resolve(null),
      listProjectLlmConfigs(db, projectId),
    ]);

    return c.json({
      rounds,
      focus_round_id: focus?.id ?? null,
      health,
      llm_configs: llmConfigs,
    });
  },
);

export default app;
