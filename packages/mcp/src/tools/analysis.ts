import { z } from "zod";
import type { ApiClient } from "../client.js";
import type { ToolDef } from "./types.js";

type QueryValue = string | number | boolean | undefined;

/** Path parameters arrive snake_cased; the api-client resource encodes them. */
function argId(args: Record<string, unknown>, key: string): string {
  return String(args[key]);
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

type MetricsOptions = NonNullable<
  Parameters<ApiClient["rounds"]["metrics"]>[1]
>;

/** Adapts the tool's verbatim k/threshold inputs to the api-client options.
 * The resource joins k back into a comma list and serializes the threshold,
 * so the wire query is unchanged. */
function metricsOptions(
  args: Record<string, unknown>,
): MetricsOptions | undefined {
  const opts: MetricsOptions = {};
  if (args.k !== undefined) {
    opts.k =
      typeof args.k === "number"
        ? [args.k]
        : String(args.k)
            .split(",")
            .map((part) => Number(part.trim()));
  }
  if (args.gain !== undefined) {
    opts.gain = args.gain as MetricsOptions["gain"];
  }
  if (args.weight !== undefined) {
    opts.weight = args.weight as MetricsOptions["weight"];
  }
  if (args.relevance_threshold !== undefined) {
    opts.relevanceThreshold = Number(args.relevance_threshold);
  }
  return Object.keys(opts).length === 0 ? undefined : opts;
}

/** compare_rounds accepts one k as a number or a numeric string. */
function compareK(args: Record<string, unknown>): number | undefined {
  return args.k === undefined ? undefined : Number(String(args.k).trim());
}

const textDecoder = new TextDecoder();

/** The export endpoints return bytes; the tools surface the CSV text. */
function decodeCsv(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

const projectId = z.string().min(1).describe("Project id.");
const roundId = z.string().min(1).describe("Evaluation round id.");
const queryId = z.string().min(1).describe("Query id.");

/** The worker parses these filters leniently and disables a filter it cannot
 * read (empty/malformed values), so the schema must not reject or coerce a
 * value the endpoint would otherwise accept. Keeping strings verbatim also
 * preserves "filter disabled" for an empty string instead of coercing it to
 * epoch 0. */
const lenientQueryValue = z.union([z.string(), z.number()]);

/** Strict non-negative integer, matching the worker's `/^\d+$/` parsers.
 * "" and "1e1" are rejected instead of becoming 0 and 10. Numbers are
 * accepted for clients that send JSON numbers. The handler converts the
 * value to the numeric `MetricsOptions.relevanceThreshold`. */
const nonNegativeIntegerQuery = z.union([
  z.number().int().min(0),
  z.string().regex(/^\d+$/, "A non-negative integer."),
]);

/** `k` list matching the worker's `parseKs`: a number or a comma-separated
 * list of digit strings with optional whitespace, where every entry is a
 * positive integer (0 is rejected). The handler splits it into the numeric
 * `MetricsOptions.k` array; the api-client rejoins it as `k=...`, preserving
 * the worker-equivalent query. */
const kListQuery = z.union([
  z.number().int().min(1),
  z.string().superRefine((value, ctx) => {
    for (const part of value.split(",")) {
      const trimmed = part.trim();
      if (!/^\d+$/.test(trimmed) || Number(trimmed) === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Comma-separated positive integers.",
        });
        return;
      }
    }
  }),
]);

/** Single `k` matching the worker's `parseSingleK`: one positive integer,
 * optionally surrounded by whitespace. The handler parses it into the numeric
 * `k` passed to `rounds.compare`. */
const singleKQuery = z.union([
  z.number().int().min(1),
  z
    .string()
    .regex(/^\s*\d+\s*$/, "A single positive integer.")
    .refine((value) => Number(value.trim()) > 0, "A single positive integer."),
]);

// Shared by both performance endpoints (same filter semantics).
const performanceQuery = {
  from: lenientQueryValue
    .optional()
    .describe(
      "Inclusive lower bound as unix seconds; empty or malformed values are ignored by the worker.",
    ),
  to: lenientQueryValue
    .optional()
    .describe(
      "Inclusive upper bound as unix seconds; empty or malformed values are ignored by the worker.",
    ),
  round_id: z
    .string()
    .optional()
    .describe("Restrict to one round of this project."),
};

const performanceQueryKeys = ["from", "to", "round_id"] as const;

const searchJudgmentsQuery = {
  user_id: z.string().optional().describe("Only judgments by this user."),
  round_id: z.string().optional().describe("Only judgments of this round."),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
};

const auditLogsQuery = {
  action: z.string().optional().describe("Exact audit action filter."),
  entity: z.string().optional().describe("Exact audited entity filter."),
  from: lenientQueryValue
    .optional()
    .describe(
      "Inclusive lower bound as unix seconds; the worker parses it leniently and ignores unreadable values.",
    ),
  to: lenientQueryValue
    .optional()
    .describe(
      "Inclusive upper bound as unix seconds; the worker parses it leniently and ignores unreadable values.",
    ),
  page: lenientQueryValue
    .optional()
    .describe(
      "1-based page; the worker returns 50 rows per page and falls back to page 1 for invalid or out-of-range values.",
    ),
};

export const analysisTools: ToolDef[] = [
  {
    name: "get_round_metrics",
    description:
      "Fetch a round's evaluation metrics (NDCG/Precision/MRR at each k, overall plus by_category and by_query_type, with coverage and pair counts). Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. Default basis: k=5,10,20, gain=exp, weight=frequency, relevance_threshold=max(1, levels-2). Optional overrides: k is a comma-separated list of positive integers, gain is exp|linear, weight is frequency|none, and relevance_threshold is a non-negative integer below the project's grading levels. Cross-tenant rounds are 404. Returns { round_id, status, graded_pairs, total_pairs, ks, gain, weight, relevance_threshold, overall, by_category, by_query_type, coverage }.",
    schema: {
      round_id: roundId,
      k: kListQuery
        .optional()
        .describe("Comma-separated k values; default 5,10,20."),
      gain: z
        .enum(["exp", "linear"])
        .optional()
        .describe("Gain mode; default exp."),
      weight: z
        .enum(["frequency", "none"])
        .optional()
        .describe("Aggregation weighting; default frequency."),
      relevance_threshold: nonNegativeIntegerQuery
        .optional()
        .describe(
          "Precision/MRR relevance line; must be below the grading levels; default max(1, levels-2).",
        ),
    },
    handler: (client: ApiClient, args) => {
      const round = argId(args, "round_id");
      const opts = metricsOptions(args);
      return opts === undefined
        ? client.rounds.metrics(round)
        : client.rounds.metrics(round, opts);
    },
  },
  {
    name: "compare_rounds",
    description:
      "Compare two rounds of the same project per query and overall at one NDCG cut-off. Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. The comparison basis is fixed (gain=exp, weight=frequency, default relevance threshold) so rounds stay comparable — only k is adjustable (a single positive integer, default 10). Self-comparison is 400 invalid_params; cross-tenant, cross-project, and unknown rounds are 404. Returns { a, b, k, shared_queries, per_query } where per_query unions both rounds' graded queries and a missing side is null.",
    schema: {
      round_a: roundId.describe("Baseline round id."),
      round_b: roundId.describe("Round id compared against the baseline."),
      k: singleKQuery
        .optional()
        .describe("Single NDCG cut-off; default 10."),
    },
    handler: (client: ApiClient, args) => {
      const a = argId(args, "round_a");
      const b = argId(args, "round_b");
      const k = compareK(args);
      return k === undefined
        ? client.rounds.compare(a, b)
        : client.rounds.compare(a, b, { k });
    },
  },
  {
    name: "get_query_judgments",
    description:
      "Drill a round metric down to one query's full ranked pair list and every judgment behind it. Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. The query must belong to the round's project (cross-tenant and unknown ids are 404). Returns { query, pairs }; each pair carries the product snapshot, rank, final_grade/final_source (null when unfinalized), its judgments (including resample audit rows) and the latest resample record or null.",
    schema: {
      round_id: roundId,
      query_id: queryId,
    },
    handler: (client: ApiClient, args) =>
      client.judgments.byRoundQuery(
        argId(args, "round_id"),
        argId(args, "query_id"),
      ),
  },
  {
    name: "get_round_qc",
    description:
      "Fetch a round's quality-control report: double-judged agreement rate, Cohen's kappa and threshold breach, in-task golden accuracy, suspended raters, and derived breaker alerts. Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. Cross-tenant rounds are 404. Returns { totalJudged, agreed, agreementRate, kappa, kappaThresholdBreached, golden, suspendedRaters, alerts }.",
    schema: { round_id: roundId },
    handler: (client: ApiClient, args) =>
      client.qc.get(argId(args, "round_id")),
  },
  {
    name: "get_performance",
    description:
      "Fetch a project's real-time performance report across raters, arbitrators, and LLM judges. Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. Optional filters: from/to (unix seconds; empty or malformed values are accepted and ignored by the worker) and round_id (a round of this project). Cross-tenant projects and foreign rounds are 404. Rates are null when their denominator is zero. Returns { raters, arbitrators, llm_judges } (plus the applied window metadata).",
    schema: {
      project_id: projectId,
      ...performanceQuery,
    },
    handler: (client: ApiClient, args) =>
      client.performance.get(
        argId(args, "project_id"),
        pickQuery(args, performanceQueryKeys),
      ),
  },
  {
    name: "get_performance_csv",
    description:
      "Export the same project performance report as raw CSV text. Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. Optional filters: from/to (unix seconds; empty or malformed values are accepted and ignored by the worker) and round_id (a round of this project); cross-tenant projects and foreign rounds are 404. Returns the worker's CSV bytes verbatim (UTF-8 with BOM, three RATERS/ARBITRATORS/LLM_JUDGES sections) — it is raw CSV text, not JSON, so do not parse it as JSON.",
    schema: {
      project_id: projectId,
      ...performanceQuery,
    },
    handler: async (client: ApiClient, args) =>
      decodeCsv(
        await client.exports.performanceCsv(
          argId(args, "project_id"),
          pickQuery(args, performanceQueryKeys),
        ),
      ),
  },
  {
    name: "search_judgments",
    description:
      "Search a project's judgments newest first for the performance drill-down, with judge or LLM-config name, source, grade, reason, round, query text, product title, and timestamp. Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. Optional filters: user_id and round_id; limit (1-100, default 20) and offset (>= 0, default 0). Cross-tenant projects are 404. Returns { judgments, total }.",
    schema: {
      project_id: projectId,
      ...searchJudgmentsQuery,
    },
    handler: (client: ApiClient, args) =>
      client.judgments.list(
        argId(args, "project_id"),
        pickQuery(args, ["user_id", "round_id", "limit", "offset"]),
      ),
  },
  {
    name: "export_labels_csv",
    description:
      "Export a project's active gold labels as raw CSV text (query_text, product_id, grade, source, version, updated_at). Any authenticated tenant user may call this; no project_manager role is required. Cross-tenant projects are 404. Returns the worker's CSV bytes verbatim (UTF-8 with BOM) — it is raw CSV text, not JSON, so do not parse it as JSON.",
    schema: { project_id: projectId },
    handler: async (client: ApiClient, args) =>
      decodeCsv(await client.exports.labelsCsv(argId(args, "project_id"))),
  },
  {
    name: "list_audit_logs",
    description:
      "List a project's audit trail, newest first, 50 rows per page. Requires tenant_admin or project_manager; a caller without either role receives the worker's 403 unchanged. Optional filters: action and entity (exact matches), from/to (unix seconds, inclusive; parsed leniently with integer-prefix semantics and ignored when unreadable), and page (1-based; the worker falls back to 1 for invalid or out-of-range values). A page beyond the end returns an empty logs array. Cross-tenant projects are 404. Returns { logs, total, page, pages }.",
    schema: {
      project_id: projectId,
      ...auditLogsQuery,
    },
    handler: (client: ApiClient, args) =>
      client.audit.list(
        argId(args, "project_id"),
        pickQuery(args, ["action", "entity", "from", "to", "page"]),
      ),
  },
];
