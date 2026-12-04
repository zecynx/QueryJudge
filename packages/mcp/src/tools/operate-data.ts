import { z } from "zod";
import type { ApiClient } from "../client.js";
import type { ToolDef } from "./types.js";

type QueryValue = string | number | boolean | undefined;

/** Path parameters arrive snake_cased and untrusted; encode before joining. */
function pathId(args: Record<string, unknown>, key: string): string {
  return encodeURIComponent(String(args[key]));
}

/** Copies only the supplied query fields, so the worker still applies its
 * own defaults when the caller omits them. */
function pickQuery(
  args: Record<string, unknown>,
  keys: readonly string[],
): Record<string, QueryValue> | undefined {
  const query: Record<string, QueryValue> = {};
  let hasValue = false;
  for (const key of keys) {
    const value = args[key];
    if (value !== undefined) {
      query[key] = value as QueryValue;
      hasValue = true;
    }
  }
  return hasValue ? query : undefined;
}

/** Same-name body pass-through; undefined optional fields stay omitted. */
function pickBody(
  args: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of keys) {
    if (args[key] !== undefined) {
      body[key] = args[key];
    }
  }
  return body;
}

const projectId = z.string().min(1).describe("Project id.");
const setId = z.string().min(1).describe("Query set id.");
const taskId = z.string().min(1).describe("Golden task id.");
const sourceId = z.string().min(1).describe("Search source id.");
const configId = z.string().min(1).describe("LLM config id.");

// ---------------------------------------------------------------------------
// query-sets sampling spec (mirrors worker query-sets.ts field by field)
// ---------------------------------------------------------------------------

const filtersSchema = z
  .object({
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
      size: z.number().int().min(1).max(50000),
      seed: z.number().int().min(0),
      filters: filtersSchema.optional(),
    })
    .strict(),
  z
    .object({
      method: z.literal("pps"),
      size: z.number().int().min(1).max(50000),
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

const goldenTaskManualShape = {
  query_id: z.string().min(1).optional().describe("Query id (manual variant)."),
  product_id: z
    .string()
    .min(1)
    .optional()
    .describe("Product id (manual variant)."),
  grade: z
    .number()
    .int()
    .optional()
    .describe("Grade within the project's grading levels (manual variant)."),
};

export const operateDataTools: ToolDef[] = [
  {
    name: "list_projects",
    description:
      "List every project in your tenant with its configuration (gradingConfig, fingerprintFields, dispatchConfig, qcConfig). Any authenticated user may call this; no project_manager role is required. Returns { projects: [...] }.",
    schema: {},
    handler: (client: ApiClient) =>
      client.request("GET", "/api/projects", {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "get_project",
    description:
      "Fetch one project's full configuration by id, including gradingConfig (levels), fingerprintFields, dispatchConfig, and qcConfig. Any authenticated user may call this; no project_manager role is required. A project outside your tenant is indistinguishable from a missing one (404 not_found).",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request("GET", `/api/projects/${pathId(args, "project_id")}`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "list_queries",
    description:
      "List a project's imported query library, oldest first. Any authenticated user may call this; no project_manager role is required. Optional query: limit (>= 1, default 50; the worker caps pages at 500) and offset (>= 0, default 0). Returns { queries: [{ id, text, category, queryType, frequency, createdAt }], total }.",
    schema: {
      project_id: projectId,
      limit: z.coerce.number().int().min(1).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/queries`,
        {
          query: pickQuery(args, ["limit", "offset"]),
          body: undefined,
        },
      ),
  },
  {
    name: "import_queries",
    description:
      "Import queries into a project's library from a CSV or JSONL file body. Requires tenant_admin or project_manager. Required: format (\"csv\" | \"jsonl\") and content (the raw file text, at most 5 MB). Existing duplicates and rows without usable text are counted, not rejected. The body is sent verbatim, so quotes, backslashes, newlines, emoji, and CSV/JSON escaping pass through untouched. Returns { imported, duplicates, skipped }.",
    schema: {
      project_id: projectId,
      format: z
        .enum(["csv", "jsonl"])
        .describe("Source file format; the worker parses content accordingly."),
      content: z.string().describe("Raw file text (max 5 MB)."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/queries/import`,
        { query: undefined, body: pickBody(args, ["format", "content"]) },
      ),
  },
  {
    name: "list_query_sets",
    description:
      "List a project's query sets (sampling draws), newest first. Requires tenant_admin or project_manager. Each set carries member_count and referenced_rounds (evaluation rounds referencing it); the sampling spec is detail-only. Returns { sets: [...] }.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/query-sets`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "get_query_set",
    description:
      "Fetch one query set's detail: the full stored sampling spec (including server stamps) plus one page of member queries. Requires tenant_admin or project_manager. Optional query: limit (>= 1, default 50; capped at 500) and offset (>= 0, default 0). Returns { set, members, total } where total is the full member count, not the page size.",
    schema: {
      project_id: projectId,
      set_id: setId,
      limit: z.coerce.number().int().min(1).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/query-sets/${pathId(args, "set_id")}`,
        { query: pickQuery(args, ["limit", "offset"]), body: undefined },
      ),
  },
  {
    name: "create_query_set",
    description:
      "Draw and persist a query set (sample) for a project. Requires tenant_admin or project_manager. Required: name (1-200 chars) and spec; description is optional. spec is discriminated on method: random or pps { method, size (1-50000), seed (int >= 0), filters?: { category?, query_type? } }, or stratified { method, seed, filters?, strata: { mode: \"auto_quantile\", tiers?: { head, mid, tail } (must sum to 1), quota } | { mode: \"manual\", boundaries: [{ key, min_freq }], quota } }. Returns { set } with the server-stamped spec (library_size, drawn_at, and numeric strata boundaries).",
    schema: {
      project_id: projectId,
      name: z.string().min(1).max(200).describe("Set name."),
      description: z.string().optional().describe("Optional set description."),
      spec: specSchema.describe("Sampling spec."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/query-sets`,
        {
          query: undefined,
          body: pickBody(args, ["name", "description", "spec"]),
        },
      ),
  },
  {
    name: "preview_query_set",
    description:
      "Dry-run a sampling spec without writing anything. Requires tenant_admin or project_manager. Required: spec (same shape as create_query_set). Returns { stats, estimated_size }; sampling problems come back as 400 codes such as empty_frame, quota_exceeds_population, or invalid_spec.",
    schema: {
      project_id: projectId,
      spec: specSchema.describe("Sampling spec to preview."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/query-sets/preview`,
        { query: undefined, body: pickBody(args, ["spec"]) },
      ),
  },
  {
    name: "update_query_set",
    description:
      "Rename or re-describe a query set. Requires tenant_admin or project_manager. Members and spec are immutable; only name (1-200 chars) and description (string or null to clear) may change. At least one field is required. Returns { set }.",
    schema: {
      project_id: projectId,
      set_id: setId,
      name: z.string().min(1).max(200).optional().describe("New set name."),
      description: z
        .string()
        .nullable()
        .optional()
        .describe("New description, or null to clear it."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "PATCH",
        `/api/projects/${pathId(args, "project_id")}/query-sets/${pathId(args, "set_id")}`,
        { query: undefined, body: pickBody(args, ["name", "description"]) },
      ),
  },
  {
    name: "delete_query_set",
    description:
      "Delete a query set and its members. Requires tenant_admin or project_manager. Refuses with 409 set_in_use while any evaluation round references the set, because sets are frozen history. Returns 204 with no body.",
    schema: { project_id: projectId, set_id: setId },
    handler: (client: ApiClient, args) =>
      client.request(
        "DELETE",
        `/api/projects/${pathId(args, "project_id")}/query-sets/${pathId(args, "set_id")}`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "list_golden_tasks",
    description:
      "List a project's whole golden-task bank, active and delisted, oldest first. Requires tenant_admin or project_manager. Each item carries the query text and the product's latest snapshot (product is null for manually entered products with no snapshot). Returns { items: [...] }.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/golden-tasks`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "create_golden_task",
    description:
      "Add a golden task to a project's bank. Requires tenant_admin or project_manager. Two body variants: manual { query_id, product_id, grade, rationale }, or { from_pair_id, rationale } to record a finalized comparison pair (query, product, and grade are derived from the pair's active gold label; the pair must be finalized, otherwise the worker returns 409 pair_not_finalized). rationale is required and must be non-blank. Returns the created task.",
    schema: {
      project_id: projectId,
      ...goldenTaskManualShape,
      from_pair_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Finalized comparison pair id; replaces query_id/product_id/grade.",
        ),
      rationale: z.string().trim().min(1).describe("Non-blank rationale."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/golden-tasks`,
        {
          query: undefined,
          body: pickBody(args, [
            "query_id",
            "product_id",
            "grade",
            "from_pair_id",
            "rationale",
          ]),
        },
      ),
  },
  {
    name: "update_golden_task",
    description:
      "Update a golden task's rationale and/or delist it. Requires tenant_admin or project_manager. Body: rationale (non-blank string) and/or active (boolean; false delists the task while preserving results history — there is no delete). At least one field is required. Returns the updated task.",
    schema: {
      project_id: projectId,
      task_id: taskId,
      active: z
        .boolean()
        .optional()
        .describe("false delists the task; true relists it."),
      rationale: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("New non-blank rationale."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "PATCH",
        `/api/projects/${pathId(args, "project_id")}/golden-tasks/${pathId(args, "task_id")}`,
        { query: undefined, body: pickBody(args, ["active", "rationale"]) },
      ),
  },
  {
    name: "list_search_sources",
    description:
      "List a project's configured search sources. Requires tenant_admin or project_manager. Credentials are always masked (no secret or ciphertext is returned); request_tpl and response_map are returned as stored. Returns { items: [...] }.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/search-sources`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "test_search_source",
    description:
      "Run one live query against a configured search source. Requires tenant_admin or project_manager. Required body: query_text (1-1000 chars). Both success and failure return HTTP 200, so inspect body.ok: success is { ok: true, count, sample } (sample holds up to 3 products), failure is { ok: false, error: { code, message } }.",
    schema: {
      project_id: projectId,
      source_id: sourceId,
      query_text: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .describe("Query text to send to the source."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/search-sources/${pathId(args, "source_id")}/test`,
        { query: undefined, body: pickBody(args, ["query_text"]) },
      ),
  },
  {
    name: "list_search_source_templates",
    description:
      "List the built-in search-source templates (generic, elasticsearch, solr). Any authenticated user may call this; no project_manager role is required. Use a template's request_tpl/response_map as a starting point when configuring a source. Returns { templates: [...] }.",
    schema: {},
    handler: (client: ApiClient) =>
      client.request("GET", "/api/search-source-templates", {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "list_llm_configs",
    description:
      "List a project's LLM judge configurations. Any authenticated user may call this; reads do not require a project_manager role (writes do). api_key is always masked; prompt_template and prompt_version are included. Returns { configs: [...] }.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/llm-configs`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "test_llm_config",
    description:
      "Run one live LLM annotation with a configured judge; nothing is persisted. Requires tenant_admin or project_manager. Required body: query_text (1-1000 chars) and product { title (1-500 chars), category?, price?, attrs? }. Both success and failure return HTTP 200, so inspect body.ok: success is { ok: true, grade, reason }, failure is { ok: false, error: { code, message } }.",
    schema: {
      project_id: projectId,
      config_id: configId,
      query_text: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .describe("Query text to annotate."),
      product: z
        .object({
          title: z.string().trim().min(1).max(500),
          category: z.string().max(500).optional(),
          price: z.string().max(100).optional(),
          attrs: z.unknown().optional(),
        })
        .strict()
        .describe("Product under test."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/llm-configs/${pathId(args, "config_id")}/test`,
        { query: undefined, body: pickBody(args, ["query_text", "product"]) },
      ),
  },
];
