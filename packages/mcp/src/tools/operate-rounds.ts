import { z } from "zod";
import type { ApiClient } from "../client.js";
import type { ToolDef } from "./types.js";

/** Path parameters arrive snake_cased and untrusted; encode before joining. */
function pathId(args: Record<string, unknown>, key: string): string {
  return encodeURIComponent(String(args[key]));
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
const roundId = z.string().min(1).describe("Evaluation round id.");
const configId = z.string().min(1).describe("LLM config id.");
const runId = z.string().min(1).describe("LLM calibration run id.");

// ---------------------------------------------------------------------------
// round create body (mirrors worker rounds.ts createSchema/judgingSchema)
// ---------------------------------------------------------------------------

const judgingSchema = z
  .object({
    mode: z
      .enum(["human", "human_llm", "llm_panel"])
      .describe(
        "Judging mode: human, human_llm (exactly one config), or llm_panel (exactly two distinct enabled configs).",
      ),
    llm_config_ids: z
      .array(z.string().min(1))
      .max(2)
      .default([])
      .describe("LLM config ids; count must match the mode."),
  })
  .strict()
  .describe("Judging configuration, fixed for the life of the round.");

// ---------------------------------------------------------------------------
// invalidations resolve body (mirrors worker invalidations.ts resolveSchema)
// ---------------------------------------------------------------------------

const resolveSchema = z
  .object({
    pair_ids: z
      .array(z.string().min(1))
      .min(1)
      .describe("Non-empty list of invalidated pair ids of this round."),
    action: z
      .enum(["rejudge", "reuse"])
      .describe(
        "rejudge returns the pairs to pending; reuse finalizes them as exemptions.",
      ),
    reason: z
      .string()
      .optional()
      .describe("Required (non-empty) when action is reuse."),
  })
  .strict();

export const operateRoundsTools: ToolDef[] = [
  {
    name: "list_rounds",
    description:
      "List a project's evaluation rounds, oldest first, each with pair-status counts; management users also get the round's judging mode and source query set. Any authenticated user may call this; no project_manager role is required for this read. Returns { rounds, total }.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request("GET", `/api/projects/${pathId(args, "project_id")}/rounds`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "get_round",
    description:
      "Fetch one round's basics (id, projectId, name, status) by id. Any authenticated user may call this; no project_manager role is required — it is deliberately role-open so a round can be resolved to its project. A round outside your tenant is a 404 not_found.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request("GET", `/api/rounds/${pathId(args, "round_id")}`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "create_round",
    description:
      "Create an evaluation round in a project. Requires tenant_admin or project_manager. Required: name (1-200 chars). Optional: search_source_id (start the round 'collecting' from a configured search source; otherwise it is a file-import 'draft'), query_set_id (draw the round's queries from that set; ignored for file-import rounds), top_n (1-100, default 20, search-source rounds only), and judging. judging is { mode: \"human\" | \"human_llm\" | \"llm_panel\", llm_config_ids?: string[] }. The judging mode is fixed at creation and cannot be changed later: human takes no config ids, human_llm requires exactly one, and llm_panel requires exactly two distinct ENABLED configs of this project (otherwise 400 invalid_llm_config). Returns { round }.",
    schema: {
      project_id: projectId,
      name: z.string().min(1).max(200).describe("Round name."),
      search_source_id: z
        .string()
        .min(1)
        .optional()
        .describe("Search source id; creates a collecting round instead of a draft."),
      query_set_id: z
        .string()
        .min(1)
        .optional()
        .describe("Query set id for search-source rounds; ignored for file imports."),
      top_n: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe("Results kept per query for search-source rounds."),
      judging: judgingSchema.optional(),
    },
    handler: (client: ApiClient, args) =>
      client.request("POST", `/api/projects/${pathId(args, "project_id")}/rounds`, {
        query: undefined,
        body: pickBody(args, [
          "name",
          "search_source_id",
          "query_set_id",
          "top_n",
          "judging",
        ]),
      }),
  },
  {
    name: "start_round",
    description:
      "Start a draft round (draft → rating). Requires tenant_admin or project_manager. The round must be draft and have at least one pair (409 no_pairs otherwise), and its invalidation review queue must be empty: if any pair is still 'invalidated' the worker returns 409 unresolved_invalidations with a count — call resolve_invalidations first. A round still collecting returns 409 round_collecting. Returns { round }.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request("POST", `/api/rounds/${pathId(args, "round_id")}/start`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "get_round_progress",
    description:
      "Fetch a round's judging progress: pair counts by status, integer completion percent, reuse stats, and fetch-job tallies; management users also get LLM-job tallies. Any authenticated user may call this; no project_manager role is required for this read. Returns { status, project_id, total, pending, rating, arbitration, invalidated, finalized, percent, reuse, fetch, llm }.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request("GET", `/api/rounds/${pathId(args, "round_id")}/progress`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "import_results",
    description:
      "Import search results into a draft file-import round as CSV or JSONL. Requires tenant_admin or project_manager. Required: format (\"csv\" | \"jsonl\") and content (raw file text, at most 5 MB). Rows are matched to the project's query library by normalized text; unmatched queries and invalid rows are counted, not rejected. The round must be draft (409 round_not_draft) and not collecting (409 round_collecting); import triggers reuse detection and LLM enqueue. Returns { pairs_created, queries_unmatched, unmatched_samples, invalid_rows, invalid_samples, reuse }.",
    schema: {
      round_id: roundId,
      format: z
        .enum(["csv", "jsonl"])
        .describe("Source file format; the worker parses content accordingly."),
      content: z.string().describe("Raw file text (max 5 MB)."),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/rounds/${pathId(args, "round_id")}/import-results`,
        { query: undefined, body: pickBody(args, ["format", "content"]) },
      ),
  },
  {
    name: "retry_round_fetch",
    description:
      "Retry fetch jobs that will never resolve on their own — failed jobs plus pending jobs stranded past the stale timeout — for a collecting or draft round. Requires tenant_admin or project_manager. Resets each job and redispatches queue messages; a draft round drops back to collecting until retries resolve. Returns { retried }; other round statuses return 409 round_not_retryable.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/rounds/${pathId(args, "round_id")}/fetch/retry`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "retry_llm_annotate",
    description:
      "Retry LLM annotation jobs that will never resolve on their own — failed jobs plus pending jobs stranded past the stale timeout — in any round status. Requires tenant_admin or project_manager. Resets each job and redispatches queue messages; an already-resolved pair is a harmless success-skip. Returns { retried }.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/rounds/${pathId(args, "round_id")}/annotate/retry`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "fallback_llm_to_human",
    description:
      "Demote pairs whose LLM annotation will never finish to human judging. Requires tenant_admin or project_manager. Only pending/rating pairs with fewer than two human/LLM votes and a failed LLM job are eligible; existing votes are preserved and humanVotesRequired is raised for the missing votes. Idempotent: pairs already resolved or lacking a failed job are left untouched, so re-running is safe. Returns { demoted }.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/rounds/${pathId(args, "round_id")}/annotate/fallback`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "list_invalidations",
    description:
      "List a round's invalidated pairs queued for PM review, with query text, staged previous grade, current and previous snapshots, and changed fingerprint fields. Requires tenant_admin or project_manager. Read-only; any round status may be viewed. Returns { items }.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/rounds/${pathId(args, "round_id")}/invalidations`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "resolve_invalidations",
    description:
      "Batch-resolve a draft round's invalidated pairs. Requires tenant_admin or project_manager. Required: pair_ids (non-empty) and action (\"rejudge\" | \"reuse\"); reason is optional otherwise. rejudge returns the pairs to pending and permanently skips later auto-reuse detection; reuse finalizes them in place with the staged grade as an exemption and requires a non-empty reason (400 reason_required). Ids of other rounds or already-resolved pairs are counted in skipped. The round must be draft (409 round_not_draft). Returns { resolved, skipped }.",
    schema: {
      round_id: roundId,
      ...resolveSchema.shape,
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/rounds/${pathId(args, "round_id")}/invalidations/resolve`,
        {
          query: undefined,
          body: pickBody(args, ["pair_ids", "action", "reason"]),
        },
      ),
  },
  {
    name: "start_resample",
    description:
      "Start quality-control resampling of a done round. Requires tenant_admin or project_manager. The round must be done (409 round_not_done). Samples finished fresh (non-reused) pairs at the project's resample ratio and assigns each to an eligible rater who did not judge it. Idempotent while resample assignments are still outstanding: returns { sampled: 0, skipped: 0, already_in_progress: true }; otherwise returns { sampled, skipped }.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.request("POST", `/api/rounds/${pathId(args, "round_id")}/resample`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "run_llm_calibration",
    description:
      "Start a golden-task calibration run for one LLM config. Requires tenant_admin or project_manager. Scores the config against the project's active golden tasks, one pending item per task. A disabled config returns 409 llm_disabled, another running calibration of the SAME config returns 409 calibration_running, and no active golden tasks returns 400 no_golden_tasks. Returns { run_id, total }.",
    schema: { project_id: projectId, config_id: configId },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/llm-configs/${pathId(args, "config_id")}/calibrations`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "list_llm_calibrations",
    description:
      "List a project's LLM calibration runs, newest first, joined with the config name and aggregated total/done/correct/accuracy. Requires tenant_admin or project_manager. Returns { runs }.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/llm-calibrations`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "get_llm_calibration",
    description:
      "Fetch one calibration run plus per-item detail (query text, product title, expected/LLM grade, correct, reason, status, error). Requires tenant_admin or project_manager. A run of another project or tenant is a 404 not_found. Returns { run, items }.",
    schema: { project_id: projectId, run_id: runId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/llm-calibrations/${pathId(args, "run_id")}`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "retry_llm_calibration",
    description:
      "Retry failed calibration items and pending items stranded past the stale timeout. Requires tenant_admin or project_manager. Resets each item and redispatches queue messages; a done run is immutable (409 run_not_retryable). Returns { retried }.",
    schema: { project_id: projectId, run_id: runId },
    handler: (client: ApiClient, args) =>
      client.request(
        "POST",
        `/api/projects/${pathId(args, "project_id")}/llm-calibrations/${pathId(args, "run_id")}/retry`,
        { query: undefined, body: undefined },
      ),
  },
];
