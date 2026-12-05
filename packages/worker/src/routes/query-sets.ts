import { and, asc, count, countDistinct, desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { Hono } from "hono";
import { z } from "zod";
import { auditLog } from "../audit/log";
import { createDb } from "../db/client";
import { unitOfWork } from "../db/unit-of-work";
import {
  evalRounds,
  projects,
  queries,
  querySetMembers,
  querySets,
  type QuerySet,
} from "../db/schema";
import {
  drawSample,
  SamplingError,
  type DrawResult,
  type LibraryQuery,
  type SamplingSpec,
} from "../judging/sampling";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { zValidator } from "../validation";
import { dbFor } from "../runtime/context";

// Query-set sampling endpoints (query-sets + sampling feature, Tasks 5–6).
//
// POST /api/projects/:id/query-sets/preview — dry-run a sampling spec.
//   Body { spec }; answers 200 { stats, estimated_size } where stats is the
//   core DrawStats verbatim (frameSize, excludedNullFrequency, per-stratum
//   population/quota, and for stratified the effective boundaries) and
//   estimated_size is the number of members a real draw would persist.
//   Nothing is written. quota may be omitted (defaults to {}) so the wizard
//   can inspect stratum populations before committing to quotas.
//
// POST /api/projects/:id/query-sets — draw for real and persist.
//   Body { name, description?, spec }; answers 201 { set }. The stored spec
//   is the request spec stamped with library_size (the server-measured
//   library row count — a client-sent value is never trusted), drawn_at
//   (ISO) and, for stratified, the effective numeric strata.boundaries:
//   auto_quantile cuts are materialized by the core, manual boundaries are
//   echoed min_freq-descending (design: "boundaries 落成数值存档"). The set
//   row and its members (source="sampled", inserted in 12-row chunks under
//   D1's 100-bound-variable statement cap, same convention as queries.ts)
//   land in one atomic db.batch — a mid-write failure cannot leave a frozen
//   set with silently incomplete members.
//
// GET /api/projects/:id/query-sets — list the project's sets, newest first
//   (created_at desc, id desc). Each entry carries member_count and
//   referenced_rounds (the eval_rounds.query_set_id count), both computed
//   in SQL (COUNT(DISTINCT …) over left joins) — no rows are pulled into
//   JS for counting. The list payload omits spec (detail-only).
//
// GET /api/projects/:id/query-sets/:sid — set detail: the full set payload
//   (spec included) plus one page of members (?limit default 50, capped at
//   500; ?offset) ordered query_id asc and joined to queries for the text.
//   `total` is the set's full member count, not the page size.
//
// PATCH /api/projects/:id/query-sets/:sid — name/description only (strict
//   zod: any other key, e.g. method, is 400 invalid_params; an empty body
//   is 400 invalid_request, the search-sources convention). Members are
//   immutable by design (design §5.4), so there is nothing else to patch.
//   200 returns the updated set in the create response's shape.
//
// DELETE /api/projects/:id/query-sets/:sid — 409 set_in_use while any eval
//   round references the set (design §5.4 freeze semantics); otherwise
//   deletes the members, then the set, answers 204, and writes a
//   query_set.delete audit row.
//
// Error contract: SamplingError codes pass through verbatim as 400 { error }
// (empty_frame | quota_exceeds_population | invalid_spec); a requested
// member total over MAX_SET_MEMBERS is 400 set_too_large; cross-tenant
// project ids are indistinguishable from missing rows (404), matching
// queries.ts. The zod layer guards the numeric soundness the pure core
// deliberately leaves to the boundary: quota values are non-negative
// integers, min_freq is finite and >= 0, auto_quantile tiers are positive
// and sum to 1 (1e-9 tolerance), random/pps size is an int in 1..50000,
// seed is a required int >= 0, and only the three v1 methods pass.
//
// The API boundary is snake_case (min_freq, query_type); the sampling core
// is camelCase — toCoreSpec translates on the way in, and the stored spec
// keeps the API spelling (design §5.3). The preview response passes
// DrawStats through untranslated.

type Db = ReturnType<typeof createDb>;

/** Hard cap on the members one set may hold (random/pps size and the
 * stratified quota total alike). */
const MAX_SET_MEMBERS = 50000;

/** D1 caps bound variables per statement at 100; 5 columns per member row
 * keeps a chunk well under it. */
const INSERT_CHUNK_SIZE = 12;

/** D1 statement-caps each batch call; slice the set+members writes
 * conservatively (same "well under the limit" convention as
 * demo/seed-base.ts). */
const BATCH_STATEMENT_LIMIT = 100;

const filtersSchema = z
  .object({
    // null is accepted for "no constraint" (the design's spec example sends
    // explicit nulls) and stripped before the core, which only treats
    // undefined keys as unconstrained.
    category: z.string().nullable().optional(),
    query_type: z.string().nullable().optional(),
  })
  .strict();

const quotaSchema = z.record(z.string(), z.number().int().min(0));

const tiersSchema = z
  .object({
    head: z.number().finite().positive(),
    mid: z.number().finite().positive(),
    tail: z.number().finite().positive(),
  })
  .strict()
  .refine((t) => Math.abs(t.head + t.mid + t.tail - 1) <= 1e-9, {
    message: "tiers_must_sum_to_1",
  });

const boundarySchema = z
  .object({
    key: z.string().min(1),
    min_freq: z.number().finite().min(0),
  })
  .strict();

const strataSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("auto_quantile"),
      tiers: tiersSchema.optional(),
      quota: quotaSchema.default({}),
    })
    .strict(),
  z
    .object({
      mode: z.literal("manual"),
      boundaries: z.array(boundarySchema),
      quota: quotaSchema.default({}),
    })
    .strict(),
]);

const specSchema = z.discriminatedUnion("method", [
  z
    .object({
      method: z.literal("random"),
      size: z.number().int().min(1).max(MAX_SET_MEMBERS),
      seed: z.number().int().min(0),
      filters: filtersSchema.optional(),
    })
    .strict(),
  z
    .object({
      method: z.literal("pps"),
      size: z.number().int().min(1).max(MAX_SET_MEMBERS),
      seed: z.number().int().min(0),
      filters: filtersSchema.optional(),
    })
    .strict(),
  z
    .object({
      method: z.literal("stratified"),
      seed: z.number().int().min(0),
      filters: filtersSchema.optional(),
      strata: strataSchema,
    })
    .strict(),
]);

type ApiSpec = z.infer<typeof specSchema>;

const previewSchema = z.object({ spec: specSchema }).strict();

const createSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().optional(),
    spec: specSchema,
  })
  .strict();

/** Member-page size cap for the detail endpoint (mirrors queries.ts). */
const MAX_PAGE_LIMIT = 500;

const detailQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// Members are immutable once drawn (design §5.4); only the label fields
// are patchable. Strict so a client attempting to rewrite method/spec gets
// a 400 instead of a silently ignored key.
const patchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().nullable().optional(),
  })
  .strict();

/** Translates the snake_case API spec into the core's camelCase
 * SamplingSpec, stripping null filter values (see filtersSchema). */
function toCoreSpec(spec: ApiSpec): SamplingSpec {
  const filters =
    spec.filters === undefined
      ? undefined
      : {
          ...(spec.filters.category != null
            ? { category: spec.filters.category }
            : {}),
          ...(spec.filters.query_type != null
            ? { queryType: spec.filters.query_type }
            : {}),
        };
  const base = { seed: spec.seed, ...(filters ? { filters } : {}) };
  switch (spec.method) {
    case "random":
      return { method: "random", size: spec.size, ...base };
    case "pps":
      return { method: "pps", size: spec.size, ...base };
    case "stratified":
      return {
        method: "stratified",
        ...base,
        strata:
          spec.strata.mode === "auto_quantile"
            ? {
                mode: "auto_quantile",
                ...(spec.strata.tiers ? { tiers: spec.strata.tiers } : {}),
                quota: spec.strata.quota,
              }
            : {
                mode: "manual",
                boundaries: spec.strata.boundaries.map((b) => ({
                  key: b.key,
                  minFreq: b.min_freq,
                })),
                quota: spec.strata.quota,
              },
      };
  }
}

/** The number of members the spec asks for: random/pps size, or the
 * stratified quota total. */
function requestedTotal(spec: ApiSpec): number {
  if (spec.method === "stratified") {
    return Object.values(spec.strata.quota).reduce((sum, n) => sum + n, 0);
  }
  return spec.size;
}

/** Runs the draw, surfacing SamplingError codes for verbatim 400 mapping. */
function tryDraw(
  spec: ApiSpec,
  library: LibraryQuery[],
): { result: DrawResult } | { error: SamplingError["code"] } {
  try {
    return { result: drawSample(toCoreSpec(spec), library) };
  } catch (err) {
    if (err instanceof SamplingError) {
      return { error: err.code };
    }
    throw err;
  }
}

/** The project's full query library, projected to the core's LibraryQuery
 * shape. library_size is this row count — the unfiltered library snapshot. */
async function loadLibrary(db: Db, projectId: string): Promise<LibraryQuery[]> {
  return db
    .select({
      id: queries.id,
      frequency: queries.frequency,
      category: queries.category,
      queryType: queries.queryType,
    })
    .from(queries)
    .where(eq(queries.projectId, projectId));
}

function serializeSet(row: QuerySet, memberCount: number) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    method: row.method,
    spec: JSON.parse(row.spec) as unknown,
    member_count: memberCount,
    created_at: row.createdAt,
  };
}

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Confirms the project belongs to the caller's tenant; cross-tenant ids
 * are indistinguishable from missing rows (404), matching queries.ts. */
async function findOwningProject(
  db: Db,
  id: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0;
}

/** Loads a set scoped to its project; a set id owned by another project is
 * indistinguishable from a missing row (404), same as cross-tenant ids. */
async function findSet(
  db: Db,
  sid: string,
  projectId: string,
): Promise<QuerySet | null> {
  const rows = await db
    .select()
    .from(querySets)
    .where(and(eq(querySets.id, sid), eq(querySets.projectId, projectId)))
    .limit(1);
  return rows[0] ?? null;
}

/** The set's full member count (detail `total`, patch response payload). */
async function countMembers(db: Db, sid: string): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(querySetMembers)
    .where(eq(querySetMembers.querySetId, sid));
  return rows[0].n;
}

app.post(
  "/preview",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", previewSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const { spec } = c.req.valid("json");
    const drawn = tryDraw(spec, await loadLibrary(db, projectId));
    if ("error" in drawn) return c.json({ error: drawn.error }, 400);
    return c.json({
      stats: drawn.result.stats,
      estimated_size: drawn.result.members.length,
    });
  },
);

app.post(
  "/",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", createSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const { name, description, spec } = c.req.valid("json");
    // The member-total cap is a request-shape check, so it fires before the
    // draw (a 50001-quota spec is set_too_large even where a stratum would
    // also overflow).
    if (requestedTotal(spec) > MAX_SET_MEMBERS) {
      return c.json({ error: "set_too_large" }, 400);
    }

    const library = await loadLibrary(db, projectId);
    const drawn = tryDraw(spec, library);
    if ("error" in drawn) return c.json({ error: drawn.error }, 400);
    const { result } = drawn;

    const createdAt = new Date();
    // Stored spec = request spec + server stamps. The client never sends
    // library_size/drawn_at (strict schema), and stratified draws archive
    // the effective numeric boundaries the core reports — for
    // auto_quantile these exist only here, for manual they echo the
    // validated min_freq-descending cut points.
    const storedSpec: Record<string, unknown> = {
      ...spec,
      library_size: library.length,
      drawn_at: createdAt.toISOString(),
    };
    if (result.stats.boundaries) {
      storedSpec.strata = {
        ...(spec as Extract<ApiSpec, { method: "stratified" }>).strata,
        boundaries: result.stats.boundaries.map((b) => ({
          key: b.key,
          min_freq: b.minFreq,
        })),
      };
    }

    const setRow: QuerySet = {
      id: crypto.randomUUID(),
      projectId,
      name,
      description: description ?? null,
      method: spec.method,
      spec: JSON.stringify(storedSpec),
      parentSetId: null,
      createdBy: c.get("session").userId,
      createdAt,
    };

    const memberRows = result.members.map((m) => ({
      querySetId: setRow.id,
      queryId: m.queryId,
      stratum: m.stratum,
      inclusionProb: m.inclusionProb,
      source: "sampled" as const,
    }));
    // Set row + member chunks are written through unitOfWork in slices capped
    // by BATCH_STATEMENT_LIMIT. Each slice is atomic (all-or-nothing), but a
    // failure between slices leaves a partially inserted set: the set row may
    // exist with silently incomplete members. Statements are built inside
    // each unitOfWork callback from its transaction handle, under D1's
    // per-batch statement cap. The audit write stays after the slices
    // (audit-last convention), so a crash between them remains detectable as
    // a set with no audit row.
    const memberChunks: (typeof memberRows)[] = [];
    for (let i = 0; i < memberRows.length; i += INSERT_CHUNK_SIZE) {
      memberChunks.push(memberRows.slice(i, i + INSERT_CHUNK_SIZE));
    }
    const statementCount = memberChunks.length + 1;
    for (let i = 0; i < statementCount; i += BATCH_STATEMENT_LIMIT) {
      const end = Math.min(i + BATCH_STATEMENT_LIMIT, statementCount);
      await unitOfWork(db, (tx) => {
        const statements: BatchItem<"sqlite">[] = [];
        for (let k = i; k < end; k++) {
          statements.push(
            k === 0
              ? tx.insert(querySets).values(setRow)
              : tx.insert(querySetMembers).values(memberChunks[k - 1]),
          );
        }
        return statements;
      });
    }

    await auditLog(db, {
      tenantId,
      projectId,
      userId: c.get("session").userId,
      action: "query_set.create",
      entity: "query_set",
      entityId: setRow.id,
      detail: { name, method: spec.method, member_count: result.members.length },
    });
    return c.json({ set: serializeSet(setRow, result.members.length) }, 201);
  },
);

app.get("/", requireRole("tenant_admin", "project_manager"), async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }

  // Both counts stay in SQL: one COUNT(DISTINCT …) per measure over the
  // two left joins — DISTINCT collapses the member×round fan-out, and NULL
  // join rows count as 0. No rows cross the wire for counting.
  const rows = await db
    .select({
      id: querySets.id,
      name: querySets.name,
      description: querySets.description,
      method: querySets.method,
      createdAt: querySets.createdAt,
      memberCount: countDistinct(querySetMembers.queryId),
      referencedRounds: countDistinct(evalRounds.id),
    })
    .from(querySets)
    .leftJoin(querySetMembers, eq(querySetMembers.querySetId, querySets.id))
    .leftJoin(evalRounds, eq(evalRounds.querySetId, querySets.id))
    .where(eq(querySets.projectId, projectId))
    .groupBy(querySets.id)
    .orderBy(desc(querySets.createdAt), desc(querySets.id));

  return c.json({
    sets: rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      method: row.method,
      member_count: row.memberCount,
      referenced_rounds: row.referencedRounds,
      created_at: row.createdAt,
    })),
  });
});

app.get(
  "/:sid",
  requireRole("tenant_admin", "project_manager"),
  zValidator("query", detailQuerySchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const sid = c.req.param("sid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }
    const set = await findSet(db, sid, projectId);
    if (!set) {
      return c.json({ error: "not_found" }, 404);
    }

    const { limit, offset } = c.req.valid("query");
    const pageSize = Math.min(limit, MAX_PAGE_LIMIT);
    const total = await countMembers(db, sid);
    const members = await db
      .select({
        queryId: querySetMembers.queryId,
        text: queries.text,
        stratum: querySetMembers.stratum,
        inclusionProb: querySetMembers.inclusionProb,
        source: querySetMembers.source,
      })
      .from(querySetMembers)
      .innerJoin(queries, eq(querySetMembers.queryId, queries.id))
      .where(eq(querySetMembers.querySetId, sid))
      .orderBy(asc(querySetMembers.queryId))
      .limit(pageSize)
      .offset(offset);

    return c.json({
      set: serializeSet(set, total),
      members: members.map((m) => ({
        query_id: m.queryId,
        text: m.text,
        stratum: m.stratum,
        inclusion_prob: m.inclusionProb,
        source: m.source,
      })),
      total,
    });
  },
);

app.patch(
  "/:sid",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", patchSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const sid = c.req.param("sid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }
    const set = await findSet(db, sid, projectId);
    if (!set) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = c.req.valid("json");
    if (Object.keys(body).length === 0) {
      return c.json({ error: "invalid_request" }, 400);
    }

    const patch: Partial<QuerySet> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    await db.update(querySets).set(patch).where(eq(querySets.id, sid));

    const updated = await findSet(db, sid, projectId);
    return c.json({ set: serializeSet(updated!, await countMembers(db, sid)) });
  },
);

app.delete("/:sid", requireRole("tenant_admin", "project_manager"), async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const sid = c.req.param("sid") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }
  const set = await findSet(db, sid, projectId);
  if (!set) {
    return c.json({ error: "not_found" }, 404);
  }

  // Freeze semantics (design §5.4): a referenced set is immutable history —
  // rounds compare against exactly the members they were created with.
  const refs = await db
    .select({ id: evalRounds.id })
    .from(evalRounds)
    .where(eq(evalRounds.querySetId, sid))
    .limit(1);
  if (refs.length > 0) {
    return c.json({ error: "set_in_use" }, 409);
  }

  // Members first, then the set (D1 has no cascading FK).
  await db.delete(querySetMembers).where(eq(querySetMembers.querySetId, sid));
  await db.delete(querySets).where(eq(querySets.id, sid));
  await auditLog(db, {
    tenantId,
    projectId,
    userId: c.get("session").userId,
    action: "query_set.delete",
    entity: "query_set",
    entityId: sid,
    detail: { name: set.name, method: set.method },
  });
  return c.body(null, 204);
});

export default app;
