import { zValidator } from "../validation";
import { and, asc, count, eq, exists, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { auditLog } from "../audit/log";
import type { Database, QueryDb } from "../db/database";
import {
  evalRounds,
  fetchJobs,
  judgments,
  llmConfigs,
  llmJobs,
  memberships,
  pairs,
  projects,
  queries,
  querySetMembers,
  querySets,
  searchSources,
} from "../db/schema";
import { DEMO_ROUND_QUERY_CAP, isDemoMode } from "../demo/gate";
import { queryHash } from "../judging/fingerprint";
import { finalizeRoundIfComplete } from "../judging/fetch-consumer";
import { parseDelimited } from "../judging/parse";
import {
  persistQueryResults,
  type PersistItem,
  type SnapshotSeed,
} from "../judging/persist-pairs";
import { detectReuse } from "../judging/reuse";
import { syncRoundStatus } from "../judging/round-status";
import { STALE_PENDING_MINUTES } from "../judging/retry-policy";
import {
  DEFAULT_CASCADE_ROUTING,
  enqueueLlmJobs,
  parseRoundJudging,
  type RoundJudging,
} from "../llm/enqueue";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor, services } from "../runtime/context";

type Round = typeof evalRounds.$inferSelect;
type Db = Database;

const MAX_CONTENT_BYTES = 5 * 1024 * 1024;
const MAX_SAMPLES = 20;

/** Queue sendBatch accepts at most 100 messages per call (same cap as
 *  enqueue.ts) — set-based round creation and round-wide retries both
 *  exceed it, so every dispatch in this file loops over ≤100-message
 *  slices. */
const SEND_CHUNK_SIZE = 100;

// M7: per-round judging mode. Absent → the human default, so M1-M6 clients
// and rounds are naturally equivalent. Semantic validation (id counts per
// mode, project ownership, enabled) happens in the handler — zod only
// shapes the payload.
// M9 llm_cascade: routing is stored on the round but ignored by the three
// earlier modes; zod validates cascade routing ranges and applies defaults.
const cascadeRoutingSchema = z
  .object({
    confidence_threshold: z.number().gt(0).lte(1).default(0.8),
    audit_ratio: z.number().gte(0).lte(1).default(0.1),
    confidence_trigger: z.boolean().default(true),
    new_category_ratio: z.number().gte(0).lte(1).default(1.0),
    slice_categories: z.array(z.string()).max(50).default([]),
  })
  .strict();

const judgingSchema = z
  .object({
    mode: z.enum(["human", "human_llm", "llm_panel", "llm_cascade"]),
    llm_config_ids: z.array(z.string().min(1)).max(2).default([]),
    routing: cascadeRoutingSchema.optional(),
  })
  .strict();

const createSchema = z
  .object({
    name: z.string().min(1).max(200),
    // M6: create the round against a search source instead of waiting for a
    // file import. The round starts 'collecting' and one fetch job +
    // queue message is created per project query (or per query-set member
    // when query_set_id is given); the fetch consumer flips the round to
    // 'draft' when all jobs resolve.
    search_source_id: z.string().min(1).optional(),
    // Optional query-set reference for search-source rounds: the round draws
    // its queries from the set's members instead of the full library.
    // Ignored (not stored, not validated) for file-import rounds.
    query_set_id: z.string().min(1).optional(),
    // Results kept per query (connector-side top-N). Only meaningful with
    // search_source_id; ignored for file-import rounds.
    top_n: z.number().int().min(1).max(100).default(20),
    judging: judgingSchema.optional(),
  })
  .strict();

const importSchema = z
  .object({
    format: z.enum(["csv", "jsonl"]),
    content: z.string(),
  })
  .strict();

const PAIR_STATUSES = [
  "pending",
  "rating",
  "arbitration",
  "invalidated",
  "finalized",
] as const;

function serializeRound(
  row: Round,
  pairCounts: Record<string, number> = Object.fromEntries(
    PAIR_STATUSES.map((s) => [s, 0]),
  ),
  includeJudging = true,
  // The round's source query set, pre-loaded by the caller (undefined → the
  // key is omitted entirely). Like `judging`, the key is management-view
  // only: the double-blind contract hides from raters whether a round drew
  // from a named set.
  querySet?: { id: string; name: string } | null,
) {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    status: row.status,
    createdAt: row.createdAt,
    pairCounts,
    ...(includeJudging && querySet !== undefined ? { query_set: querySet } : {}),
    // PM/admin read back the judging mode (human default for pre-M7 rounds).
    // For judging roles the key is absent, not null: mode and config ids are
    // LLM implementation details hidden by the double-blind contract.
    // llm_cascade is the only mode that exposes routing; earlier modes keep
    // the exact pre-cascade response shape.
    ...(includeJudging
      ? {
          judging: (() => {
            const j = parseRoundJudging(row.config);
            return j.mode === "llm_cascade"
              ? j
              : { mode: j.mode, llm_config_ids: j.llm_config_ids };
          })(),
        }
      : {}),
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

/** Only management roles may see LLM judging configuration/progress. A user
 * holding both a judging role and PM/admin keeps the management view. */
async function canSeeLlmRoundMetadata(
  db: Db,
  userId: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.tenantId, tenantId),
        inArray(memberships.role, ["tenant_admin", "project_manager"]),
        isNull(memberships.projectId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Semantic check of a round's judging mode: human takes no config ids,
 *  human_llm exactly one, llm_panel and llm_cascade exactly two distinct ones;
 *  every id must be an ENABLED llm_configs row of THIS project
 *  (400 invalid_llm_config). */
async function isValidJudging(
  db: Db,
  projectId: string,
  judging: RoundJudging,
): Promise<boolean> {
  const ids = judging.llm_config_ids;
  if (judging.mode === "human") return ids.length === 0;
  if (judging.mode === "human_llm" && ids.length !== 1) return false;
  if (
    (judging.mode === "llm_panel" || judging.mode === "llm_cascade") &&
    (ids.length !== 2 || ids[0] === ids[1])
  ) {
    return false;
  }
  const rows = await db
    .select({ id: llmConfigs.id })
    .from(llmConfigs)
    .where(
      and(
        eq(llmConfigs.projectId, projectId),
        eq(llmConfigs.enabled, 1),
        inArray(llmConfigs.id, ids),
      ),
    );
  return rows.length === ids.length;
}

/** Loads a round together with its project, scoped to the caller's tenant. */
async function findOwningRound(
  db: Db,
  roundId: string,
  tenantId: string,
): Promise<{ round: Round; fingerprintFields: string[] } | null> {
  const rows = await db
    .select({ round: evalRounds, project: projects })
    .from(evalRounds)
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(and(eq(evalRounds.id, roundId), eq(projects.tenantId, tenantId)))
    .limit(1);
  if (rows.length === 0) {
    return null;
  }
  let fingerprintFields: string[] = ["title", "category", "image_url", "price"];
  try {
    const parsed: unknown = JSON.parse(rows[0].project.fingerprintFields);
    if (Array.isArray(parsed) && parsed.every((f) => typeof f === "string")) {
      fingerprintFields = parsed;
    }
  } catch {
    // Keep the default on malformed config.
  }
  return { round: rows[0].round, fingerprintFields };
}

/** Loads a query set owned by the project together with its member query ids
 * (ascending — the dispatch order for fetch jobs and queue messages). A set
 * id owned by another project is indistinguishable from a missing row
 * (null), matching the search-source ownership check. */
async function findSetMembers(
  db: Db,
  setId: string,
  projectId: string,
): Promise<{ id: string; name: string; memberQueryIds: string[] } | null> {
  const setRows = await db
    .select({ id: querySets.id, name: querySets.name })
    .from(querySets)
    .where(and(eq(querySets.id, setId), eq(querySets.projectId, projectId)))
    .limit(1);
  if (setRows.length === 0) {
    return null;
  }
  const members = await db
    .select({ queryId: querySetMembers.queryId })
    .from(querySetMembers)
    .where(eq(querySetMembers.querySetId, setId))
    .orderBy(asc(querySetMembers.queryId));
  return { ...setRows[0], memberQueryIds: members.map((m) => m.queryId) };
}

app.post(
  "/projects/:id/rounds",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", createSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const { name, search_source_id, query_set_id, top_n, judging: judgingInput } =
      c.req.valid("json");
    const judging: RoundJudging = judgingInput
      ? {
          ...judgingInput,
          routing: judgingInput.routing ?? DEFAULT_CASCADE_ROUTING,
        }
      : {
          mode: "human",
          llm_config_ids: [],
          routing: DEFAULT_CASCADE_ROUTING,
        };
    if (!(await isValidJudging(db, projectId, judging))) {
      return c.json({ error: "invalid_llm_config" }, 400);
    }

    if (search_source_id !== undefined) {
      // Cross-project source ids are indistinguishable from missing ones.
      const sourceRows = await db
        .select({ id: searchSources.id })
        .from(searchSources)
        .where(
          and(
            eq(searchSources.id, search_source_id),
            eq(searchSources.projectId, projectId),
          ),
        )
        .limit(1);
      if (sourceRows.length === 0) {
        return c.json({ error: "not_found" }, 404);
      }
      const searchFetch = services(c).queues.searchFetch;
      if (!searchFetch) {
        // wrangler.toml always binds SEARCH_FETCH; only a misconfigured
        // deployment (or a hand-rolled test env) can land here.
        return c.json({ error: "queue_not_configured" }, 503);
      }

      // Task 7: with query_set_id the round draws its queries from that
      // set's members instead of the full library. The set must belong to
      // this project, hold at least one member, and — on demo deployments
      // only — stay under the demo round cap. All checks run before any
      // round/job row or queue message exists (the FK on
      // eval_rounds.query_set_id is only the backstop).
      let querySet: { id: string; name: string } | null = null;
      let memberQueryIds: string[] | null = null;
      if (query_set_id !== undefined) {
        const set = await findSetMembers(db, query_set_id, projectId);
        if (!set) {
          return c.json({ error: "not_found" }, 404);
        }
        if (set.memberQueryIds.length === 0) {
          return c.json({ error: "empty_set" }, 409);
        }
        if (
          isDemoMode(services(c).config) &&
          set.memberQueryIds.length > DEMO_ROUND_QUERY_CAP
        ) {
          return c.json({ error: "demo_round_too_large" }, 409);
        }
        querySet = { id: set.id, name: set.name };
        memberQueryIds = set.memberQueryIds;
      }

      // The round's query set is the referenced set's members when
      // query_set_id was given, otherwise the project's full query library
      // (the M2 file-import flow matches import rows against the same
      // library).
      const queryRows =
        memberQueryIds !== null
          ? memberQueryIds.map((id) => ({ id }))
          : await db
              .select({ id: queries.id })
              .from(queries)
              .where(eq(queries.projectId, projectId))
              .orderBy(asc(queries.createdAt), asc(queries.id));

      // An empty library would deadlock the round: zero jobs and zero
      // messages means finalizeRoundIfComplete never runs, so the round
      // would stay 'collecting' forever with import/start both 409ing.
      // Reject before any round/job row or queue message exists (same
      // style as start's no_pairs).
      if (queryRows.length === 0) {
        return c.json({ error: "no_queries" }, 409);
      }

      const round: Round = {
        id: crypto.randomUUID(),
        projectId,
        name,
        status: "collecting",
        // judging merges into the existing config keys (top_n), never
        // replaces them.
        config: JSON.stringify({ top_n, judging }),
        searchSourceId: search_source_id,
        // Set-based rounds store the reference; full-library rounds keep null.
        querySetId: querySet ? querySet.id : null,
        createdAt: new Date(),
      };
      await db.insert(evalRounds).values(round);

      // Fetch jobs first, then queue messages: a consumer must never see a
      // message whose job row does not exist yet.
      for (const q of queryRows) {
        await db.insert(fetchJobs).values({
          id: crypto.randomUUID(),
          roundId: round.id,
          queryId: q.id,
        });
      }
      // Queue messages go out in ≤100-message sendBatch chunks (the
      // Cloudflare Queues cap) — set-based rounds make >100 the normal
      // case, and one over-cap call would throw after the round/job rows
      // persist but before the audit row. Chunked dispatch still narrows
      // the row→message window to one tight loop (per-message sends could
      // crash mid-loop; any jobs still stranded are rescued by
      // fetch/retry's stale-pending sweep).
      const messages = queryRows.map((q) => ({
        body: { round_id: round.id, query_id: q.id },
      }));
      for (let i = 0; i < messages.length; i += SEND_CHUNK_SIZE) {
        await searchFetch.sendBatch(messages.slice(i, i + SEND_CHUNK_SIZE));
      }

      await auditLog(db, {
        tenantId,
        projectId,
        userId: c.get("session").userId,
        action: "round.create",
        entity: "round",
        entityId: round.id,
        detail: { name, search_source_id },
      });
      // Management-only route (requireRole above), so the query_set key —
      // the referenced set or null for full-library rounds — is safe to emit.
      return c.json(
        { round: serializeRound(round, undefined, true, querySet) },
        201,
      );
    }

    const round: Round = {
      id: crypto.randomUUID(),
      projectId,
      name,
      status: "draft",
      config: JSON.stringify({ judging }),
      // File-imported round; search-source rounds arrive with M6 Task 5.
      searchSourceId: null,
      // File-import rounds ignore query_set_id (not stored, not validated):
      // the field only has meaning for search-source rounds.
      querySetId: null,
      createdAt: new Date(),
    };
    await db.insert(evalRounds).values(round);
    await auditLog(db, {
      tenantId,
      projectId,
      userId: c.get("session").userId,
      action: "round.create",
      entity: "round",
      entityId: round.id,
      detail: { name },
    });
    return c.json({ round: serializeRound(round, undefined, true, null) }, 201);
  },
);

/** Lists a project's rounds with pair counts and (for management) judging
 *  metadata plus the source query set. Shared by the rounds list and the
 *  dashboard aggregate so both views cannot drift. */
export async function listProjectRounds(
  db: Db,
  projectId: string,
  includeJudging: boolean,
) {
  const rows = await db
    .select()
    .from(evalRounds)
    .where(eq(evalRounds.projectId, projectId))
    .orderBy(asc(evalRounds.createdAt), asc(evalRounds.id));

  // One grouped COUNT per round; rounds without pairs stay at zero counts.
  const countsByRound = new Map<string, Record<string, number>>();
  if (rows.length > 0) {
    const grouped = await db
      .select({ roundId: pairs.roundId, status: pairs.status, n: count() })
      .from(pairs)
      .where(
        inArray(
          pairs.roundId,
          rows.map((r) => r.id),
        ),
      )
      .groupBy(pairs.roundId, pairs.status);
    for (const g of grouped) {
      let bucket = countsByRound.get(g.roundId);
      if (!bucket) {
        bucket = Object.fromEntries(PAIR_STATUSES.map((s) => [s, 0]));
        countsByRound.set(g.roundId, bucket);
      }
      bucket[g.status] = g.n;
    }
  }

  // Management also sees which query set (if any) each round drew from. One
  // inArray lookup for the whole list — no per-round queries. Raters never
  // receive the key (serializeRound's includeJudging gate), so the lookup is
  // skipped for them.
  const querySetById = new Map<string, { id: string; name: string }>();
  if (includeJudging) {
    const setIds = [
      ...new Set(
        rows.map((r) => r.querySetId).filter((id): id is string => id !== null),
      ),
    ];
    if (setIds.length > 0) {
      const setRows = await db
        .select({ id: querySets.id, name: querySets.name })
        .from(querySets)
        .where(inArray(querySets.id, setIds));
      for (const s of setRows) {
        querySetById.set(s.id, s);
      }
    }
  }

  return rows.map((r) =>
    serializeRound(
      r,
      countsByRound.get(r.id),
      includeJudging,
      r.querySetId ? (querySetById.get(r.querySetId) ?? null) : null,
    ),
  );
}

app.get("/projects/:id/rounds", async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }

  const session = c.get("session");
  const includeJudging = await canSeeLlmRoundMetadata(
    db,
    session.userId,
    session.tenantId,
  );
  const rounds = await listProjectRounds(db, projectId, includeJudging);
  return c.json({ rounds, total: rounds.length });
});

type RawRow = Record<string, string>;

function firstNonEmpty(raw: RawRow, keys: string[]): string {
  for (const key of keys) {
    const value = raw[key];
    if (value !== undefined && value.trim() !== "") {
      return value;
    }
  }
  return "";
}

app.post(
  "/rounds/:id/import-results",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", importSchema),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    // A collecting round (M6 search source) is fed exclusively by the
    // fetch queue — file import and search fetch are mutually exclusive.
    if (found.round.status === "collecting") {
      return c.json({ error: "round_collecting" }, 409);
    }
    if (found.round.status !== "draft") {
      return c.json({ error: "round_not_draft" }, 409);
    }
    const { fingerprintFields } = found;

    const { format, content } = c.req.valid("json");
    if (new TextEncoder().encode(content).length > MAX_CONTENT_BYTES) {
      return c.json({ error: "file_too_large" }, 413);
    }

    let rawRows: RawRow[];
    try {
      rawRows = parseDelimited(content, format);
    } catch {
      return c.json({ error: "invalid_content" }, 400);
    }

    // Match import rows against the project query library by the same
    // normalized-text hash query import stores (queryHash), so a row matches
    // regardless of stray whitespace/case.
    const library = await db
      .select({ id: queries.id, hash: queries.hash })
      .from(queries)
      .where(eq(queries.projectId, found.round.projectId));
    const queryByHash = new Map(library.map((q) => [q.hash, q.id]));

    const unmatchedQueries = new Set<string>();
    const unmatchedSamples: string[] = [];
    const invalidSamples: RawRow[] = [];
    let invalidRows = 0;

    // Group accepted rows per query (insertion order preserved), then hand
    // each group to the shared persistQueryResults path — the same function
    // the M6 fetch consumer uses. Snapshot dedupe (per round/product),
    // first-occurrence-wins pair dedupe, fingerprinting and chunked inserts
    // all live there, keeping this endpoint's semantics unchanged.
    const itemsByQuery = new Map<string, PersistItem[]>();
    // Grouping must not change which row seeds a product's snapshot: the
    // pre-grouping single-pass scan took the fields of the product's first
    // occurrence in FILE order, which can live in a later-processed query
    // group. Record that first accepted row per product and pass it along.
    const snapshotSeeds = new Map<string, SnapshotSeed>();

    for (const raw of rawRows) {
      const queryText = firstNonEmpty(raw, ["query", "text", "query_text"]).trim();
      const productId = firstNonEmpty(raw, ["product_id", "productId"]).trim();
      const title = firstNonEmpty(raw, ["title"]).trim();

      // Rows without a product_id or title can never satisfy the
      // product_snapshots constraints — count and sample, never insert.
      const rankRaw = firstNonEmpty(raw, ["rank", "position"]).trim();
      const rank = Number(rankRaw);
      const rankOk = rankRaw !== "" && Number.isInteger(rank);
      if (productId === "" || title === "" || queryText === "" || !rankOk) {
        invalidRows++;
        if (invalidSamples.length < MAX_SAMPLES) {
          invalidSamples.push(raw);
        }
        continue;
      }

      const hash = queryHash(queryText);
      const queryId = queryByHash.get(hash);
      if (!queryId) {
        if (!unmatchedQueries.has(queryText)) {
          unmatchedQueries.add(queryText);
          if (unmatchedSamples.length < MAX_SAMPLES) {
            unmatchedSamples.push(queryText);
          }
        }
        continue;
      }

      const category = firstNonEmpty(raw, ["category"]).trim();
      const imageUrl = firstNonEmpty(raw, ["image_url", "imageUrl"]).trim();
      const price = firstNonEmpty(raw, ["price"]); // kept verbatim as text
      const attrsRaw = raw["attrs"] ?? raw["attributes"];
      // Stored verbatim as JSON text (parseDelimited already stringified
      // JSONL object cells); empty cells become NULL. persistQueryResults
      // stores string attrs untouched, preserving this exactly.
      const attrs = attrsRaw === undefined || attrsRaw === "" ? null : attrsRaw;

      if (!snapshotSeeds.has(productId)) {
        snapshotSeeds.set(productId, {
          title,
          category,
          image_url: imageUrl,
          price,
          attrs,
        });
      }
      let items = itemsByQuery.get(queryId);
      if (!items) {
        items = [];
        itemsByQuery.set(queryId, items);
      }
      items.push({
        product_id: productId,
        title,
        category,
        image_url: imageUrl,
        price,
        attrs,
        rank,
      });
    }

    // M7: human=2, human_llm=1, llm_panel/llm_cascade=0. A panel pair is
    // decided by its LLM jobs; fallback raises this value only when human work
    // is needed.
    const judgingMode = parseRoundJudging(found.round.config).mode;
    const humanVotesRequired =
      judgingMode === "llm_panel" || judgingMode === "llm_cascade"
        ? 0
        : judgingMode === "human_llm"
          ? 1
          : 2;
    let pairsCreated = 0;
    for (const [queryId, items] of itemsByQuery) {
      const { pairsCreated: n } = await persistQueryResults(
        db,
        found.round,
        { id: queryId },
        items,
        fingerprintFields,
        humanVotesRequired,
        snapshotSeeds,
      );
      pairsCreated += n;
    }

    // M3: classify the round's pending pairs against active gold labels
    // (reuse / invalidate / leave fresh) synchronously before responding;
    // the report is always included, even when everything is zero.
    const reuse = await detectReuse(db, roundId);

    // M7: pairs that stayed pending through reuse detection get LLM
    // annotation jobs when the round's judging mode names configs (no-op
    // for human rounds and when the queue binding is missing).
    await enqueueLlmJobs(db, services(c).queues.llmAnnotate, roundId);

    return c.json(
      {
        pairs_created: pairsCreated,
        queries_unmatched: unmatchedQueries.size,
        unmatched_samples: unmatchedSamples,
        invalid_rows: invalidRows,
        invalid_samples: invalidSamples,
        reuse,
      },
      201,
    );
  },
);

/** Round basics for any tenant member — exists mainly so the web app can
 * resolve a round to its project (e.g. redirecting legacy /rounds/:id
 * URLs). Deliberately role-open; heavier detail stays on the gated
 * endpoints below. */
app.get("/rounds/:id", async (c) => {
  const db = dbFor(c);
  const roundId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  const found = await findOwningRound(db, roundId, tenantId);
  if (!found) {
    return c.json({ error: "not_found" }, 404);
  }
  const { round } = found;
  return c.json({
    id: round.id,
    projectId: round.projectId,
    name: round.name,
    status: round.status,
  });
});

/** Round progress for the judging dashboard: pair counts by status plus an
 * integer completion percent (finalized / total, 0 for an empty round). */
app.get("/rounds/:id/progress", async (c) => {
  const db = dbFor(c);
  const roundId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  const found = await findOwningRound(db, roundId, tenantId);
  if (!found) {
    return c.json({ error: "not_found" }, 404);
  }

  const rows = await db
    .select({ status: pairs.status, reuseFlag: pairs.reuseFlag })
    .from(pairs)
    .where(eq(pairs.roundId, roundId));

  // Count every pair status (incl. 'invalidated' from M3) so the index
  // below type-checks; reuse stats are derived from finalized pairs.
  const counts: Record<(typeof pairs.status.enumValues)[number], number> = {
    pending: 0,
    rating: 0,
    arbitration: 0,
    invalidated: 0,
    finalized: 0,
  };
  let reused = 0;
  let freshJudged = 0;
  for (const row of rows) {
    counts[row.status]++;
    if (row.status === "finalized") {
      if (row.reuseFlag === 1) {
        reused++;
      } else {
        freshJudged++;
      }
    }
  }
  const total = rows.length;
  const percent = total === 0 ? 0 : Math.round((counts.finalized / total) * 100);

  // M6: fetch-job tallies for collecting/search-source rounds; null for
  // file-imported rounds (no fetch_jobs rows at all).
  const jobRows = await db
    .select({ status: fetchJobs.status, n: count() })
    .from(fetchJobs)
    .where(eq(fetchJobs.roundId, roundId))
    .groupBy(fetchJobs.status);
  let fetchStats: {
    total: number;
    pending: number;
    success: number;
    failed: number;
  } | null = null;
  if (jobRows.length > 0) {
    fetchStats = { total: 0, pending: 0, success: 0, failed: 0 };
    for (const row of jobRows) {
      fetchStats[row.status] = row.n;
      fetchStats.total += row.n;
    }
  }

  // M7: llm-job tallies are management metadata. Do not even serialize an
  // `llm: null` key for raters/arbitrators, whose blind round view must not
  // reveal whether this round uses LLM judges.
  const session = c.get("session");
  const includeLlm = await canSeeLlmRoundMetadata(
    db,
    session.userId,
    session.tenantId,
  );
  const llmJobRows = includeLlm
    ? await db
        .select({ status: llmJobs.status, n: count() })
        .from(llmJobs)
        .where(eq(llmJobs.roundId, roundId))
        .groupBy(llmJobs.status)
    : [];
  let llmStats: {
    total: number;
    pending: number;
    success: number;
    failed: number;
  } | null = null;
  if (llmJobRows.length > 0) {
    llmStats = { total: 0, pending: 0, success: 0, failed: 0 };
    for (const row of llmJobRows) {
      llmStats[row.status] = row.n;
      llmStats.total += row.n;
    }
  }

  return c.json({
    status: found.round.status,
    // Consumers of the round detail page (e.g. M5's version-compare panel)
    // need the owning project to list sibling rounds; there is no other
    // round-scoped endpoint exposing it.
    project_id: found.round.projectId,
    total,
    pending: counts.pending,
    rating: counts.rating,
    arbitration: counts.arbitration,
    invalidated: counts.invalidated,
    finalized: counts.finalized,
    percent,
    reuse: {
      reused,
      fresh_judged: freshJudged,
      invalidated_pending: counts.invalidated,
    },
    fetch: fetchStats,
    ...(includeLlm ? { llm: llmStats } : {}),
  });
});

/** M6: manual retry of fetch jobs that will never resolve on their own:
 *  failed jobs, plus pending jobs stranded past STALE_PENDING_MINUTES
 *  (their queue message was never sent or exhausted its retries). Each is
 *  reset to pending (attempts/error cleared, so the 3-attempt cap
 *  restarts) and redispatched with one queue message per job. A draft
 *  round with freshly-reset pending jobs drops back to collecting; the
 *  consumer's finalizeRoundIfComplete flips it back to draft — re-running
 *  reuse detection over the new pairs — once the retries resolve. */
app.post(
  "/rounds/:id/fetch/retry",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    if (found.round.status !== "collecting" && found.round.status !== "draft") {
      return c.json({ error: "round_not_retryable" }, 409);
    }

    const staleBefore = new Date(Date.now() - STALE_PENDING_MINUTES * 60_000);
    const retryable = await db
      .select({ id: fetchJobs.id, queryId: fetchJobs.queryId })
      .from(fetchJobs)
      .where(
        and(
          eq(fetchJobs.roundId, roundId),
          or(
            eq(fetchJobs.status, "failed"),
            and(
              eq(fetchJobs.status, "pending"),
              lt(fetchJobs.updatedAt, staleBefore),
            ),
          ),
        ),
      );
    // Nothing to redispatch: no reset, no queue send. A collecting round with
    // zero retryable jobs may be a stranded endgame (all jobs resolved but
    // finalize never ran), or may still have fresh pending jobs. Re-run
    // finalize for both cases: its inner pending guard leaves the latter
    // untouched, while the former can return to draft (M6 final-review item).
    if (retryable.length === 0) {
      if (found.round.status === "collecting") {
        await finalizeRoundIfComplete(
          db,
          services(c).queues.llmAnnotate,
          roundId,
        );
      }
      return c.json({ retried: 0 });
    }

    // Checked BEFORE any reset: resetting jobs without a queue to dispatch
    // them would strand the round with pending jobs that never resolve.
    const searchFetch = services(c).queues.searchFetch;
    if (!searchFetch) {
      return c.json({ error: "queue_not_configured" }, 503);
    }

    // Reset rows first, then send messages: a consumer must never see a
    // message whose job row is not pending yet (same ordering as round
    // creation — the fetch_jobs row is the retry state). For stale-pending
    // jobs the status write is a no-op; the attempts/error clear and the
    // fresh updated_at are what un-strand them.
    for (const job of retryable) {
      await db
        .update(fetchJobs)
        .set({ status: "pending", attempts: 0, error: null, updatedAt: new Date() })
        .where(eq(fetchJobs.id, job.id));
    }
    if (found.round.status === "draft") {
      await db
        .update(evalRounds)
        .set({ status: "collecting" })
        .where(eq(evalRounds.id, roundId));
    }
    // ≤100 messages per sendBatch (Queues cap) — a round-wide failure can
    // leave more retryable jobs than that.
    const messages = retryable.map((job) => ({
      body: { round_id: roundId, query_id: job.queryId },
    }));
    for (let i = 0; i < messages.length; i += SEND_CHUNK_SIZE) {
      await searchFetch.sendBatch(messages.slice(i, i + SEND_CHUNK_SIZE));
    }

    return c.json({ retried: retryable.length });
  },
);

/** M7: manual retry of llm annotation jobs that will never resolve on their
 *  own — the exact analog of fetch/retry above: failed jobs, plus pending
 *  jobs stranded past STALE_PENDING_MINUTES (their queue message was never
 *  sent — e.g. the enqueue sendBatch crashed mid-dispatch — or the queue
 *  exhausted max_retries on systemic errors). Each is reset to pending
 *  (attempts/error cleared, so the MAX_LLM_ATTEMPTS cap restarts) and
 *  redispatched with one queue message per job. Callable in ANY round
 *  status: leftover failures during rating are rescuable too, and the
 *  consumer's pair-status guard makes a retry on an already-resolved pair a
 *  harmless success-skip. */
app.post(
  "/rounds/:id/annotate/retry",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }

    const staleBefore = new Date(Date.now() - STALE_PENDING_MINUTES * 60_000);
    const retryable = await db
      .select({
        id: llmJobs.id,
        pairId: llmJobs.pairId,
        llmConfigId: llmJobs.llmConfigId,
      })
      .from(llmJobs)
      .where(
        and(
          eq(llmJobs.roundId, roundId),
          or(
            eq(llmJobs.status, "failed"),
            and(
              eq(llmJobs.status, "pending"),
              lt(llmJobs.updatedAt, staleBefore),
            ),
          ),
        ),
      );
    // Nothing to do: no dispatch, no error.
    if (retryable.length === 0) {
      return c.json({ retried: 0 });
    }

    // Checked BEFORE any reset: resetting jobs without a queue to dispatch
    // them would strand the pairs with pending jobs that never resolve.
    const llmAnnotate = services(c).queues.llmAnnotate;
    if (!llmAnnotate) {
      return c.json({ error: "queue_not_configured" }, 503);
    }

    // Reset rows first, then send messages: a consumer must never see a
    // message whose job row is not pending yet (same ordering as enqueue —
    // the llm_jobs row is the retry state). For stale-pending jobs the
    // status write is a no-op; the attempts/error clear and the fresh
    // updated_at are what un-strand them.
    for (const job of retryable) {
      await db
        .update(llmJobs)
        .set({ status: "pending", attempts: 0, error: null, updatedAt: new Date() })
        .where(eq(llmJobs.id, job.id));
    }
    const messages = retryable.map((job) => ({
      body: {
        kind: "pair" as const,
        round_id: roundId,
        pair_id: job.pairId,
        llm_config_id: job.llmConfigId,
        job_id: job.id,
      },
    }));
    for (let i = 0; i < messages.length; i += SEND_CHUNK_SIZE) {
      await llmAnnotate.sendBatch(messages.slice(i, i + SEND_CHUNK_SIZE));
    }

    return c.json({ retried: retryable.length });
  },
);

const TOTAL_PAIR_VOTES = sql`(SELECT COUNT(*) FROM "judgments" WHERE "judgments"."pair_id" = "pairs"."id" AND "judgments"."source" IN ('human', 'llm'))`;
const HUMAN_PAIR_VOTES = sql`(SELECT COUNT(*) FROM "judgments" WHERE "judgments"."pair_id" = "pairs"."id" AND "judgments"."source" = 'human')`;

/** Conditions are repeated inside each write, not trusted from the initial
 * candidate read: a newly arrived second vote or a disappeared failed job
 * makes both the demotion and its job deletion no-ops. */
function fallbackPairConditions(db: QueryDb, roundId: string, pairId?: string) {
  return [
    ...(pairId === undefined ? [] : [eq(pairs.id, pairId)]),
    eq(pairs.roundId, roundId),
    inArray(pairs.status, ["pending", "rating"] as const),
    lt(TOTAL_PAIR_VOTES, 2),
    exists(
      db
        .select({ one: sql`1` })
        .from(llmJobs)
        .where(
          and(
            eq(llmJobs.pairId, pairs.id),
            eq(llmJobs.roundId, roundId),
            eq(llmJobs.status, "failed"),
          ),
        ),
    ),
  ];
}

/** M7: human fallback for pairs the LLM will never finish — the escape hatch
 *  that keeps a round from deadlocking on partial or total LLM failure.
 *  Eligible pairs are pending/rating, have fewer than two human/LLM votes,
 *  and have a failed job. hvr becomes existing-human-votes + missing-votes:
 *  zero votes → 2, one LLM vote → 1, one human vote → 2. Existing votes are
 *  preserved. Each pair's hvr UPDATE and deletion of ALL its LLM jobs run in
 *  one D1 batch, with the eligibility guards repeated on both statements.
 *  Thus an in-flight consumer either writes before the atomic demotion (and
 *  changes the vote-count guard) or after it (and fails its pending-job
 *  insert guard); it cannot slip a late ballot between the two writes. */
app.post(
  "/rounds/:id/annotate/fallback",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }

    const candidates = await db
      .select({ id: pairs.id })
      .from(pairs)
      .where(and(...fallbackPairConditions(db, roundId)));
    let demoted = 0;
    for (const candidate of candidates) {
      const [updated] = await db.unitOfWork((tx) => [
        tx
          .update(pairs)
          .set({
            humanVotesRequired: sql`(${HUMAN_PAIR_VOTES}) + (2 - (${TOTAL_PAIR_VOTES}))`,
          })
          .where(and(...fallbackPairConditions(tx, roundId, candidate.id))),
        tx
          .delete(llmJobs)
          .where(
            and(
              eq(llmJobs.roundId, roundId),
              eq(llmJobs.pairId, candidate.id),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(pairs)
                  .where(and(...fallbackPairConditions(tx, roundId, candidate.id))),
              ),
            ),
          ),
      ]);
      demoted += updated.changes;
    }

    return c.json({ demoted });
  },
);

app.post(
  "/rounds/:id/start",
  requireRole("tenant_admin", "project_manager"),
  async (c) => {
    const db = dbFor(c);
    const roundId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    const found = await findOwningRound(db, roundId, tenantId);
    if (!found) {
      return c.json({ error: "not_found" }, 404);
    }
    // A collecting round (M6) is still being filled by the fetch queue;
    // it becomes startable once the consumer flips it to draft. Checked
    // before no_pairs so the caller sees the actionable reason.
    if (found.round.status === "collecting") {
      return c.json({ error: "round_collecting" }, 409);
    }
    if (found.round.status !== "draft") {
      return c.json({ error: "round_not_draft" }, 409);
    }

    const pairCount = await db
      .select({ n: count() })
      .from(pairs)
      .where(eq(pairs.roundId, roundId));
    if (pairCount[0].n === 0) {
      return c.json({ error: "no_pairs" }, 409);
    }

    // Pairs parked in the invalidation review queue (M3) must be resolved
    // — rejudged or exempted — before the round can start.
    const invalidatedCount = await db
      .select({ n: count() })
      .from(pairs)
      .where(and(eq(pairs.roundId, roundId), eq(pairs.status, "invalidated")));
    if (invalidatedCount[0].n > 0) {
      return c.json(
        { error: "unresolved_invalidations", count: invalidatedCount[0].n },
        409,
      );
    }

    await db
      .update(evalRounds)
      .set({ status: "rating" })
      .where(eq(evalRounds.id, roundId));
    // A draft can already be fully finalized by automatic reuse or reuse
    // exemptions. Synchronize immediately so the zero-new-judging case does
    // not remain rating at 100% forever, and return the persisted state.
    await syncRoundStatus(db, roundId);
    await auditLog(db, {
      tenantId,
      projectId: found.round.projectId,
      userId: c.get("session").userId,
      action: "round.start",
      entity: "round",
      entityId: roundId,
      detail: { name: found.round.name },
    });
    const current = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId))
      .limit(1);
    // This route is management-only (requireRole above — raters get 403), so
    // the query_set key is safe to emit here.
    let querySet: { id: string; name: string } | null = null;
    if (current[0].querySetId !== null) {
      const setRows = await db
        .select({ id: querySets.id, name: querySets.name })
        .from(querySets)
        .where(eq(querySets.id, current[0].querySetId))
        .limit(1);
      querySet = setRows[0] ?? null;
    }
    return c.json({
      round: serializeRound(current[0], undefined, true, querySet),
    });
  },
);

export default app;
