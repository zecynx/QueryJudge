import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import { evalRounds, projects } from "../db/schema";
import { runResample } from "../judging/resample-core";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = ReturnType<typeof createDb>;
type Round = typeof evalRounds.$inferSelect;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Loads a round with its project's qc_config, scoped to the caller's
 * tenant; cross-tenant ids are indistinguishable from missing rows (404),
 * matching rounds.ts. */
async function findOwningRound(
  db: Db,
  roundId: string,
  tenantId: string,
): Promise<{ round: Round; qcConfig: string } | null> {
  const rows = await db
    .select({ round: evalRounds, qcConfig: projects.qcConfig })
    .from(evalRounds)
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(evalRounds.id, roundId), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Sampling re-evaluation trigger (M4), PM/admin only.
 *
 * POST /api/rounds/:id/resample
 *
 * The round must be `done` — resampling audits finished work — otherwise
 * 409 `round_not_done`. Idempotent: while any resample assignment of the
 * round is still outstanding (status='assigned') a re-trigger creates
 * nothing and answers `{ sampled: 0, skipped: 0, already_in_progress: true }`.
 *
 * Candidates are the round's fresh finalized pairs (reuse_flag = 0,
 * status = 'finalized'); reused labels are excluded because no human
 * judged them this round. The draw is round(candidates × resampleRatio),
 * floored at one pair and capped at the candidate count, shuffled
 * (Fisher–Yates). Each drawn pair gets one kind='resample' assignment for
 * an eligible rater; a pair with no eligible rater counts as skipped.
 *
 * → 200 `{ sampled, skipped }`
 */
app.post(
  "/rounds/:id/resample",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    if (found.round.status !== "done") {
      return c.json({ error: "round_not_done" }, 409);
    }

    const result = await runResample(db, {
      tenantId,
      projectId: found.round.projectId,
      roundId,
      qcConfig: found.qcConfig,
    });
    if (result.alreadyInProgress) {
      return c.json({ sampled: 0, skipped: 0, already_in_progress: true });
    }
    return c.json({ sampled: result.sampled, skipped: result.skipped });
  },
);

export default app;
