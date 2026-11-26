import { and, count, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import {
  arbitrations,
  assignments,
  evalRounds,
  pairs,
  projects,
  raterQualifications,
} from "../db/schema";
import { parseQcConfig } from "../judging/breaker";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";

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

/** Fisher–Yates shuffle; the sampling draw is deliberately not persisted. */
function shuffled<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Picks the rater for one sampled pair: a user qualified in the project
 * who appears in NONE of the pair's assignments (initial or earlier
 * resample) and NOT among its arbitrators — nobody re-grades a pair they
 * touched. Among the eligible, the one with the fewest currently assigned
 * tasks wins (ties: user id, for determinism). Null when nobody is
 * eligible — the pair is then skipped.
 */
async function pickResampleRater(
  db: Db,
  projectId: string,
  pairId: string,
): Promise<string | null> {
  const involved = new Set<string>();
  const assignmentRows = await db
    .select({ userId: assignments.userId })
    .from(assignments)
    .where(eq(assignments.pairId, pairId));
  for (const row of assignmentRows) {
    involved.add(row.userId);
  }
  const arbitrationRows = await db
    .select({ arbitratorId: arbitrations.arbitratorId })
    .from(arbitrations)
    .where(eq(arbitrations.pairId, pairId));
  for (const row of arbitrationRows) {
    involved.add(row.arbitratorId);
  }

  const qualified = await db
    .select({ userId: raterQualifications.userId })
    .from(raterQualifications)
    .where(
      and(
        eq(raterQualifications.projectId, projectId),
        eq(raterQualifications.status, "qualified"),
      ),
    );
  const candidates = qualified
    .map((r) => r.userId)
    .filter((id) => !involved.has(id));
  if (candidates.length === 0) {
    return null;
  }

  const workload = await db
    .select({ userId: assignments.userId, n: count() })
    .from(assignments)
    .where(
      and(inArray(assignments.userId, candidates), eq(assignments.status, "assigned")),
    )
    .groupBy(assignments.userId);
  const load = new Map(workload.map((r) => [r.userId, r.n]));
  candidates.sort(
    (a, b) => (load.get(a) ?? 0) - (load.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0),
  );
  return candidates[0];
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
 * an eligible rater (see pickResampleRater); a pair with no eligible
 * rater counts as skipped.
 *
 * → 200 `{ sampled, skipped }`
 */
app.post(
  "/rounds/:id/resample",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = createDb(c.env);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    if (found.round.status !== "done") {
      return c.json({ error: "round_not_done" }, 409);
    }

    const inFlight = await db
      .select({ n: count() })
      .from(assignments)
      .innerJoin(pairs, eq(assignments.pairId, pairs.id))
      .where(
        and(
          eq(pairs.roundId, roundId),
          eq(assignments.kind, "resample"),
          eq(assignments.status, "assigned"),
        ),
      );
    if (inFlight[0].n > 0) {
      return c.json({ sampled: 0, skipped: 0, already_in_progress: true });
    }

    const candidates = await db
      .select({ id: pairs.id })
      .from(pairs)
      .where(
        and(
          eq(pairs.roundId, roundId),
          eq(pairs.reuseFlag, 0),
          eq(pairs.status, "finalized"),
        ),
      );

    const ratio = parseQcConfig(found.qcConfig).resampleRatio;
    const drawCount =
      candidates.length === 0
        ? 0
        : Math.min(candidates.length, Math.max(1, Math.round(candidates.length * ratio)));
    const drawn = shuffled(candidates.map((r) => r.id)).slice(0, drawCount);

    let sampled = 0;
    let skipped = 0;
    for (const pairId of drawn) {
      const userId = await pickResampleRater(db, found.round.projectId, pairId);
      if (!userId) {
        skipped++;
        continue;
      }
      const existing = await db
        .select({ n: count() })
        .from(assignments)
        .where(eq(assignments.pairId, pairId));
      await db.insert(assignments).values({
        id: crypto.randomUUID(),
        pairId,
        userId,
        kind: "resample",
        seq: existing[0].n + 1,
        status: "assigned",
      });
      sampled++;
    }

    return c.json({ sampled, skipped });
  },
);

export default app;
