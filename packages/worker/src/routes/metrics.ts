import { and, count, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../db/client";
import {
  evalRounds,
  pairs,
  projects,
  queries,
  resampleRecords,
} from "../db/schema";
import { parseLevels } from "../judging/grading";
import {
  computeMetrics,
  resolveRoundGrades,
  type GainMode,
  type QueryMeta,
  type WeightMode,
} from "../judging/metrics";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";

type Db = ReturnType<typeof createDb>;
type Round = typeof evalRounds.$inferSelect;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

const DEFAULT_KS = [5, 10, 20];
const GAIN_MODES: readonly GainMode[] = ["exp", "linear"];
const WEIGHT_MODES: readonly WeightMode[] = ["frequency", "none"];

/** Loads a round with its project's grading_config, scoped to the caller's
 * tenant; cross-tenant ids are indistinguishable from missing rows (404),
 * matching qc.ts/rounds.ts. */
async function findOwningRound(
  db: Db,
  roundId: string,
  tenantId: string,
): Promise<{ round: Round; gradingConfig: string } | null> {
  const rows = await db
    .select({ round: evalRounds, gradingConfig: projects.gradingConfig })
    .from(evalRounds)
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(evalRounds.id, roundId), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0 ? rows[0] : null;
}

/** Parses `k=5,10` into a deduplicated, ascending list of positive integers;
 * `null` on any non-positive-integer part. Undefined means "use defaults". */
function parseKs(raw: string | undefined): number[] | null {
  if (raw === undefined) return DEFAULT_KS;
  const ks: number[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const k = Number(trimmed);
    if (k === 0) return null;
    if (!ks.includes(k)) ks.push(k);
  }
  return ks.length > 0 ? ks.sort((a, b) => a - b) : null;
}

/** Parses `relevance_threshold`: a non-negative integer below `levels`.
 * Undefined falls back to max(1, levels−2); `null` marks invalid input. */
function parseRelevanceThreshold(
  raw: string | undefined,
  levels: number,
): number | null {
  if (raw === undefined) return Math.max(1, levels - 2);
  if (!/^\d+$/.test(raw)) return null;
  const threshold = Number(raw);
  return threshold < levels ? threshold : null;
}

/** Parses `k` for the compare endpoint: a single positive integer
 * (default 10). Unlike parseKs, comma-separated lists are rejected. */
function parseSingleK(raw: string | undefined): number | null {
  if (raw === undefined) return 10;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const k = Number(trimmed);
  return k > 0 ? k : null;
}

function invalidParams(c: { json: (body: unknown, status: number) => Response }, detail: string): Response {
  return c.json({ error: "invalid_params", detail }, 400);
}

/**
 * Round-level metrics report (M5), PM/admin only.
 *
 * GET /api/rounds/:id/metrics?k=5,10,20&gain=exp&weight=frequency&relevance_threshold=2
 *
 * - overall/by_category/by_query_type come from Task 1's
 *   resolveRoundGrades + computeMetrics over the round's finalized pairs;
 *   query metadata (text/category/queryType/frequency) is read from the
 *   queries table for exactly the graded queries. A k with no contributing
 *   query (empty round) aggregates to null.
 * - coverage buckets the same finalized pairs by finalization source (the
 *   union of the three buckets equals graded_pairs), plus llm_confirmed
 *   (always 0 — no LLM judge yet) and resample_overturns (this round's
 *   resample_records with overturned=1).
 * - total_pairs counts every pair of the round, finalized or not, so a
 *   partial round shows graded_pairs < total_pairs.
 */
app.get(
  "/rounds/:id/metrics",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = createDb(c.env);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    const { round } = found;
    const levels = parseLevels(found.gradingConfig);

    const ks = parseKs(c.req.query("k"));
    if (ks === null) {
      return invalidParams(c, "k must be a comma-separated list of positive integers");
    }
    const gain = c.req.query("gain") ?? "exp";
    if (!GAIN_MODES.includes(gain as GainMode)) {
      return invalidParams(c, "gain must be one of: exp, linear");
    }
    const weight = c.req.query("weight") ?? "frequency";
    if (!WEIGHT_MODES.includes(weight as WeightMode)) {
      return invalidParams(c, "weight must be one of: frequency, none");
    }
    const relevanceThreshold = parseRelevanceThreshold(
      c.req.query("relevance_threshold"),
      levels,
    );
    if (relevanceThreshold === null) {
      return invalidParams(
        c,
        `relevance_threshold must be a non-negative integer below the grading levels (${levels})`,
      );
    }

    const grades = await resolveRoundGrades(db, roundId);

    const queryIds = [...new Set(grades.map((g) => g.queryId))];
    const queryMeta = new Map<string, QueryMeta>();
    if (queryIds.length > 0) {
      const rows = await db
        .select({
          id: queries.id,
          text: queries.text,
          category: queries.category,
          queryType: queries.queryType,
          frequency: queries.frequency,
        })
        .from(queries)
        .where(inArray(queries.id, queryIds));
      for (const row of rows) {
        queryMeta.set(row.id, {
          text: row.text,
          category: row.category,
          queryType: row.queryType,
          frequency: row.frequency,
        });
      }
    }

    const metrics = computeMetrics(grades, queryMeta, {
      ks,
      gain: gain as GainMode,
      weight: weight as WeightMode,
      relevanceThreshold,
    });

    const totalRows = await db
      .select({ n: count() })
      .from(pairs)
      .where(eq(pairs.roundId, roundId));
    const totalPairs = totalRows[0]?.n ?? 0;

    const coverage = {
      reused: 0,
      human_agreed: 0,
      arbitration: 0,
      llm_confirmed: 0,
      resample_overturns: 0,
    };
    for (const g of grades) {
      coverage[g.source] += 1;
    }
    const overturnRows = await db
      .select({ n: count() })
      .from(resampleRecords)
      .where(
        and(
          eq(resampleRecords.roundId, roundId),
          eq(resampleRecords.overturned, 1),
        ),
      );
    coverage.resample_overturns = overturnRows[0]?.n ?? 0;

    return c.json({
      round_id: round.id,
      status: round.status,
      graded_pairs: grades.length,
      total_pairs: totalPairs,
      ks,
      gain,
      weight,
      relevance_threshold: relevanceThreshold,
      overall: metrics.overall,
      by_category: metrics.byCategory,
      by_query_type: metrics.byQueryType,
      coverage,
    });
  },
);

/**
 * Round comparison report (M5), PM/admin only.
 *
 * GET /api/rounds/:a/compare/:b?k=10
 *
 * Both rounds must belong to the caller's tenant AND the same project —
 * cross-tenant, cross-project, and missing ids are all indistinguishable
 * 404s. The comparison is NDCG-only at a single k (default 10), computed
 * per round from that round's finalized pairs with fixed defaults
 * (gain=exp, weight=frequency, threshold=max(1, levels−2); same project ⇒
 * same grading levels).
 *
 * per_query is the UNION of both rounds' graded queries: the side a query
 * is absent from is null (never coerced to 0), and delta = b − a is null
 * unless both sides exist. Note (M3 semantics): the same query may have
 * different product sets in the two rounds — each side's NDCG is still
 * well-defined, and delta reads as "that query's search-quality change",
 * not a per-item diff. Sorting: rows with a delta first, descending
 * (gainers at the top, decliners at the tail), then delta-less rows by
 * query_text ascending.
 */
app.get(
  "/rounds/:a/compare/:b",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = createDb(c.env);
    const tenantId = c.get("tenantId");
    const aId = c.req.param("a") ?? "";
    const bId = c.req.param("b") ?? "";

    const [foundA, foundB] = await Promise.all([
      findOwningRound(db, aId, tenantId),
      findOwningRound(db, bId, tenantId),
    ]);
    if (
      !foundA ||
      !foundB ||
      foundA.round.projectId !== foundB.round.projectId
    ) {
      return c.json({ error: "not_found" }, 404);
    }

    const k = parseSingleK(c.req.query("k"));
    if (k === null) {
      return invalidParams(c, "k must be a single positive integer");
    }

    const levels = parseLevels(foundA.gradingConfig);
    const opts = {
      ks: [k],
      gain: "exp" as GainMode,
      weight: "frequency" as WeightMode,
      relevanceThreshold: Math.max(1, levels - 2),
    };

    const metricsFor = async (roundId: string) => {
      const grades = await resolveRoundGrades(db, roundId);
      const queryIds = [...new Set(grades.map((g) => g.queryId))];
      const queryMeta = new Map<string, QueryMeta>();
      if (queryIds.length > 0) {
        const rows = await db
          .select({
            id: queries.id,
            text: queries.text,
            category: queries.category,
            queryType: queries.queryType,
            frequency: queries.frequency,
          })
          .from(queries)
          .where(inArray(queries.id, queryIds));
        for (const row of rows) {
          queryMeta.set(row.id, {
            text: row.text,
            category: row.category,
            queryType: row.queryType,
            frequency: row.frequency,
          });
        }
      }
      return computeMetrics(grades, queryMeta, opts);
    };

    const [metricsA, metricsB] = await Promise.all([
      metricsFor(foundA.round.id),
      metricsFor(foundB.round.id),
    ]);

    const byQueryA = new Map(metricsA.perQuery.map((q) => [q.queryId, q]));
    const byQueryB = new Map(metricsB.perQuery.map((q) => [q.queryId, q]));
    const allQueryIds = [...new Set([...byQueryA.keys(), ...byQueryB.keys()])];

    interface PerQueryRow {
      query_id: string;
      query_text: string;
      a: number | null;
      b: number | null;
      delta: number | null;
    }
    const perQuery: PerQueryRow[] = allQueryIds.map((queryId) => {
      const qa = byQueryA.get(queryId);
      const qb = byQueryB.get(queryId);
      const a = qa?.ndcg[k] ?? null;
      const b = qb?.ndcg[k] ?? null;
      return {
        query_id: queryId,
        query_text: qa?.queryText ?? qb?.queryText ?? "",
        a,
        b,
        delta: a !== null && b !== null ? b - a : null,
      };
    });
    const byText = (x: PerQueryRow, y: PerQueryRow) =>
      x.query_text < y.query_text ? -1 : x.query_text > y.query_text ? 1 : 0;
    perQuery.sort((x, y) => {
      if (x.delta !== null && y.delta !== null) {
        return y.delta - x.delta || byText(x, y);
      }
      if (x.delta !== null) return -1;
      if (y.delta !== null) return 1;
      return byText(x, y);
    });

    const sharedQueries = perQuery.filter(
      (q) => q.a !== null && q.b !== null,
    ).length;

    return c.json({
      a: {
        round_id: foundA.round.id,
        name: foundA.round.name,
        overall_ndcg_at_k: metricsA.overall.ndcg[k] ?? null,
      },
      b: {
        round_id: foundB.round.id,
        name: foundB.round.name,
        overall_ndcg_at_k: metricsB.overall.ndcg[k] ?? null,
      },
      k,
      shared_queries: sharedQueries,
      per_query: perQuery,
    });
  },
);

export default app;
