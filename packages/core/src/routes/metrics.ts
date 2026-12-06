import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Database } from "../db/database";
import {
  evalRounds,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  resampleRecords,
  users,
} from "../db/schema";
import { parseLevels } from "../judging/grading";
import { jsonColumn } from "../judging/json";
import {
  computeMetrics,
  resolveRoundGrades,
  type GainMode,
  type QueryMeta,
  type WeightMode,
} from "../judging/metrics";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Db = Database;
type Round = typeof evalRounds.$inferSelect;

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

const DEFAULT_KS = [5, 10, 20];
const GAIN_MODES: readonly GainMode[] = ["exp", "linear"];
const WEIGHT_MODES: readonly WeightMode[] = ["frequency", "none"];

// Pair-id IN-list chunks stay well under D1's 100-bound-variable cap (the
// drill-down's resample query adds one round_id bind on top of the ids) —
// same convention as golden.ts/invalidations.ts.
const PAIR_ID_CHUNK_SIZE = 90;

/** Runs `query` once per PAIR_ID_CHUNK_SIZE chunk of `pairIds` and returns
 * the concatenated rows; an empty list runs zero queries. Callers that rely
 * on SQL ordering must re-sort the merged rows (ORDER BY only holds within
 * one chunk). */
async function chunkedByPairIds<Row>(
  pairIds: string[],
  query: (chunk: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < pairIds.length; i += PAIR_ID_CHUNK_SIZE) {
    rows.push(...(await query(pairIds.slice(i, i + PAIR_ID_CHUNK_SIZE))));
  }
  return rows;
}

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
 * - coverage buckets the same finalized pairs by vote composition (reused /
 *   human_agreed / human_llm / llm / arbitration — the union of the five
 *   buckets equals graded_pairs), plus resample_overturns (this round's
 *   resample_records with overturned=1).
 * - total_pairs counts every pair of the round, finalized or not, so a
 *   partial round shows graded_pairs < total_pairs.
 * - per_query (?per_query=1 or ?per_query=true only) lists each graded
 *   query's id, text, and ndcg by k; absent from the default response.
 */
app.get(
  "/rounds/:id/metrics",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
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
      human_llm: 0,
      llm: 0,
      arbitration: 0,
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

    const includePerQuery =
      c.req.query("per_query") === "1" ||
      c.req.query("per_query") === "true";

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
      ...(includePerQuery
        ? {
            per_query: metrics.perQuery.map((q) => ({
              query_id: q.queryId,
              query_text: q.queryText,
              ndcg: q.ndcg,
            })),
          }
        : {}),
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
    const db = dbFor(c);
    const tenantId = c.get("tenantId");
    const aId = c.req.param("a") ?? "";
    const bId = c.req.param("b") ?? "";

    // Self-comparison is meaningless (every delta degenerates to 0); reject
    // it as a parameter error before touching the database.
    if (aId === bId) {
      return invalidParams(c, "cannot compare a round with itself");
    }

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

/**
 * Judgment drill-down (M5), PM/admin only — the "指标可回溯到判定明细" link:
 * every number the metrics/compare endpoints report can be traced back to
 * the individual judgments behind it.
 *
 * GET /api/rounds/:id/queries/:queryId/judgments
 *
 * The round is tenant-scoped (findOwningRound) and the query must belong to
 * the round's project; cross-tenant, cross-project, and unknown ids are all
 * the same 404. A query of the project that simply has no pairs in this
 * round drills to an empty list (200).
 *
 * pairs is the query's FULL ranked list for the round (rank ascending),
 * including unfinalized pairs — drilling from a metric must show the whole
 * list the metric was computed over. final_grade/final_source come from
 * Task 1's resolveRoundGrades (the exact same resolution the metrics
 * endpoints use — no second priority implementation), so unfinalized pairs
 * surface both as null. judgments lists every judgment of the pair
 * (created_at ascending, id tiebreak; source='resample' audit entries
 * included) with judge_name resolved via judge_id → users.name (null for
 * reused labels, which carry no judge). resample mounts the pair's LATEST
 * resample_records row of THIS round (round_id match) or null. product is
 * the pair's snapshot with attrs parsed per the jsonColumn convention
 * (never a raw string).
 */
app.get(
  "/rounds/:id/queries/:queryId/judgments",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const tenantId = c.get("tenantId");
    const roundId = c.req.param("id") ?? "";
    const queryId = c.req.param("queryId") ?? "";

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }

    const queryRows = await db
      .select()
      .from(queries)
      .where(
        and(
          eq(queries.id, queryId),
          eq(queries.projectId, found.round.projectId),
        ),
      )
      .limit(1);
    const query = queryRows[0];
    if (!query) {
      return c.json({ error: "not_found" }, 404);
    }

    const pairRows = await db
      .select({ pair: pairs, snapshot: productSnapshots })
      .from(pairs)
      .innerJoin(
        productSnapshots,
        eq(pairs.snapshotId, productSnapshots.id),
      )
      .where(and(eq(pairs.roundId, roundId), eq(pairs.queryId, queryId)))
      .orderBy(asc(pairs.rank), asc(pairs.id));
    const pairIds = pairRows.map((r) => r.pair.id);

    // Same source as the metrics endpoints (Task 1): only finalized pairs
    // resolve, so anything unfinalized maps to null below. Skipped entirely
    // when the query has no pairs in this round.
    const grades =
      pairIds.length > 0 ? await resolveRoundGrades(db, roundId) : [];
    const finalByPair = new Map(grades.map((g) => [g.pairId, g]));

    // Chunked under D1's bound-variable cap; SQL ORDER BY only holds within
    // a chunk, so the merged rows are re-sorted before grouping per pair
    // (created_at ascending, id tiebreak — the pre-chunking ordering).
    const judgmentRows = (
      await chunkedByPairIds(pairIds, (chunk) =>
        db
          .select({
            id: judgments.id,
            pairId: judgments.pairId,
            source: judgments.source,
            grade: judgments.grade,
            reason: judgments.reason,
            judgeName: users.name,
            createdAt: judgments.createdAt,
          })
          .from(judgments)
          .leftJoin(users, eq(judgments.judgeId, users.id))
          .where(inArray(judgments.pairId, chunk))
          .orderBy(asc(judgments.createdAt), asc(judgments.id)),
      )
    ).sort((x, y) => {
      const t = x.createdAt.getTime() - y.createdAt.getTime();
      return t !== 0 ? t : x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
    });
    const judgmentsByPair = new Map<string, typeof judgmentRows>();
    for (const row of judgmentRows) {
      const list = judgmentsByPair.get(row.pairId);
      if (list) list.push(row);
      else judgmentsByPair.set(row.pairId, [row]);
    }

    // Same chunking; the merged rows are re-sorted latest-first so the
    // first-seen-wins pick below mounts each pair's LATEST record exactly
    // as the single-query version did.
    const resampleRows = (
      await chunkedByPairIds(pairIds, (chunk) =>
        db
          .select()
          .from(resampleRecords)
          .where(
            and(
              eq(resampleRecords.roundId, roundId),
              inArray(resampleRecords.pairId, chunk),
            ),
          )
          .orderBy(desc(resampleRecords.createdAt), desc(resampleRecords.id)),
      )
    ).sort((x, y) => {
      const t = y.createdAt.getTime() - x.createdAt.getTime();
      return t !== 0 ? t : y.id < x.id ? -1 : y.id > x.id ? 1 : 0;
    });
    const latestResample = new Map<string, (typeof resampleRows)[number]>();
    for (const row of resampleRows) {
      if (!latestResample.has(row.pairId)) {
        latestResample.set(row.pairId, row);
      }
    }

    return c.json({
      query: {
        id: query.id,
        text: query.text,
        category: query.category,
        query_type: query.queryType,
        frequency: query.frequency,
      },
      pairs: pairRows.map(({ pair, snapshot }) => {
        const final = finalByPair.get(pair.id);
        const resample = latestResample.get(pair.id);
        return {
          pair_id: pair.id,
          rank: pair.rank,
          product: {
            product_id: pair.productId,
            title: snapshot.title,
            category: snapshot.category,
            image_url: snapshot.imageUrl,
            price: snapshot.price,
            attrs: jsonColumn(snapshot.attrs),
          },
          final_grade: final?.grade ?? null,
          final_source: final?.source ?? null,
          judgments: (judgmentsByPair.get(pair.id) ?? []).map((j) => ({
            source: j.source,
            grade: j.grade,
            reason: j.reason,
            judge_name: j.judgeName,
            created_at: j.createdAt,
          })),
          resample: resample
            ? {
                original_grade: resample.originalGrade,
                regrade: resample.regrade,
                overturned: resample.overturned === 1,
              }
            : null,
        };
      }),
    });
  },
);

export default app;
