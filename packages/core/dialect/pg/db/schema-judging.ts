import { sql } from "drizzle-orm";
import {
  customType,
  doublePrecision,
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  type ConvertCustomConfig,
  type PgCustomColumnBuilder,
} from "drizzle-orm/pg-core";
import { dbNow } from "./time";

const cText = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });

// customType has no `enum` config and hardcodes `enumValues: undefined`; the
// explicit builder type restores the literal union and its `enumValues`
// metadata that SQLite's `text(..., { enum })` provides, without changing the
// storage type. Callers keep deriving unions from `column.enumValues`.
type EnumTextConfig<U extends string> = Omit<
  ConvertCustomConfig<string, { data: string }>,
  "enumValues"
> & { enumValues: U[]; $type: U };

type EnumTextBuilder<U extends string> = PgCustomColumnBuilder<
  EnumTextConfig<U>
> & {
  _: { $type: U; enumValues: U[] };
};

const cEnumText = <U extends string>(name: string) =>
  cText(name) as unknown as EnumTextBuilder<U>;

type EvalRoundStatus =
  | "draft"
  | "rating"
  | "arbitrating"
  | "done"
  | "collecting";
type PairStatus =
  | "pending"
  | "rating"
  | "arbitration"
  | "finalized"
  | "invalidated";
type AssignmentKind = "initial" | "resample" | "exam" | "golden";
type AssignmentStatus = "assigned" | "submitted" | "expired";
type JudgmentSource = "human" | "arbitration" | "reused" | "resample" | "llm";
type GoldenResultContext = "exam" | "in_task";
type RaterQualificationStatus = "qualified" | "suspended";
type JobStatus = "pending" | "success" | "failed";
type CascadeDecision = "finalize_single" | "escalate";

const ts = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 0, mode: "date" })
    .notNull()
    .defaultNow()
    .$defaultFn(dbNow);

const tsNullable = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 0, mode: "date" });

const createdAt = () => ts("created_at");

const updatedAt = () => ts("updated_at");

const capturedAt = () => ts("captured_at");

const assignedAt = () => ts("assigned_at");

export const queries = pgTable(
  "queries",
  {
    id: cText("id").primaryKey(),
    projectId: cText("project_id")
      .notNull()
      .references(() => projects.id),
    text: cText("text").notNull(),
    category: cText("category"),
    queryType: cText("query_type"),
    frequency: integer("frequency"),
    hash: cText("hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("queries_project_id_hash_unique").on(t.projectId, t.hash)],
);

export const evalRounds = pgTable("eval_rounds", {
  id: cText("id").primaryKey(),
  projectId: cText("project_id")
    .notNull()
    .references(() => projects.id),
  name: cText("name").notNull(),
  // 'collecting' (M6): the round was created against a search source and its
  // fetch jobs are still running; the consumer flips it to 'draft' when
  // done. syncRoundStatus deliberately never touches 'collecting' rounds.
  // Enum is TS-level only — D1 has no CHECK constraint, so no SQL change.
  status: cEnumText<EvalRoundStatus>("status").notNull().default("draft"),
  config: cText("config").notNull().default("{}"),
  // Nullable (M6): set for rounds collected from a search source; null for
  // file-imported rounds.
  searchSourceId: cText("search_source_id").references(() => searchSources.id),
  // Nullable: set when the round draws its queries from a query set; null
  // for rounds populated without one. Lazy-referenced like search_source_id.
  querySetId: cText("query_set_id").references(() => querySets.id),
  createdAt: createdAt(),
});

export const productSnapshots = pgTable(
  "product_snapshots",
  {
    id: cText("id").primaryKey(),
    projectId: cText("project_id")
      .notNull()
      .references(() => projects.id),
    productId: cText("product_id").notNull(),
    title: cText("title").notNull(),
    category: cText("category"),
    imageUrl: cText("image_url"),
    price: cText("price"),
    attrs: cText("attrs"),
    fingerprint: cText("fingerprint").notNull(),
    capturedAt: capturedAt(),
    roundId: cText("round_id").references(() => evalRounds.id),
  },
  (t) => [
    uniqueIndex("product_snapshots_round_id_product_id_unique").on(
      t.roundId,
      t.productId,
    ),
  ],
);

export const pairs = pgTable(
  "pairs",
  {
    id: cText("id").primaryKey(),
    roundId: cText("round_id")
      .notNull()
      .references(() => evalRounds.id),
    queryId: cText("query_id")
      .notNull()
      .references(() => queries.id),
    productId: cText("product_id").notNull(),
    snapshotId: cText("snapshot_id")
      .notNull()
      .references(() => productSnapshots.id),
    rank: integer("rank").notNull(),
    // 'invalidated' (M3) marks pairs held in the invalidation review queue.
    // Enum is TS-level only — D1 has no CHECK constraint, so no SQL change.
    status: cEnumText<PairStatus>("status").notNull().default("pending"),
    reuseFlag: integer("reuse_flag").notNull().default(0),
    // Invalidation staging (M3): previous gold label's grade/fingerprint,
    // recorded when the pair is flagged 'invalidated'; cleared on rejudge.
    prevGrade: integer("prev_grade"),
    prevFingerprint: cText("prev_fingerprint"),
    // A PM's rejudge decision is durable: later imports into the same draft
    // must not send this pair back through automatic invalidation detection.
    skipReuseDetection: integer("skip_reuse_detection").notNull().default(0),
    // M7: human assignments this pair may dispatch — 0 in llm_panel and
    // llm_cascade, 1 in human_llm, 2 in human. Fallback raises it from the
    // votes still missing; finalization itself always requires two human/LLM
    // votes. Default 2 keeps pre-M7 rows naturally equivalent.
    humanVotesRequired: integer("human_votes_required").notNull().default(2),
  },
  (t) => [
    uniqueIndex("pairs_round_id_query_id_product_id_unique").on(
      t.roundId,
      t.queryId,
      t.productId,
    ),
    index("pairs_round_id_status_idx").on(t.roundId, t.status),
  ],
);

export const assignments = pgTable(
  "assignments",
  {
    id: cText("id").primaryKey(),
    // Nullable (M4): golden/exam assignments are bound to a golden task
    // instead of a pair.
    pairId: cText("pair_id").references(() => pairs.id),
    userId: cText("user_id")
      .notNull()
      .references(() => users.id),
    kind: cEnumText<AssignmentKind>("kind").notNull().default("initial"),
    seq: integer("seq").notNull(),
    status: cEnumText<AssignmentStatus>("status").notNull().default("assigned"),
    assignedAt: assignedAt(),
    submittedAt: tsNullable("submitted_at"),
    goldenTaskId: cText("golden_task_id").references(() => goldenTasks.id),
    // Nullable (M4 final review): in-task golden assignments belong to the
    // rating round selected for this dispatch. Exams and unrated golden work
    // stay unattributed and never enter round QC.
    roundId: cText("round_id").references(() => evalRounds.id),
  },
  (t) => [
    // Partial unique index (M4): only pair-bound assignments
    // (pair_id IS NOT NULL) are unique per (pair, user); golden/exam
    // assignments repeat freely per user (retakes, multiple rounds).
    uniqueIndex("assignments_pair_id_user_id_unique")
      .on(t.pairId, t.userId)
      .where(sql`pair_id IS NOT NULL`),
  ],
);

export const judgments = pgTable(
  "judgments",
  {
    id: cText("id").primaryKey(),
    pairId: cText("pair_id")
      .notNull()
      .references(() => pairs.id),
    assignmentId: cText("assignment_id").references(() => assignments.id),
    // 'reused' (M3) marks judgments written by automatic label reuse;
    // 'resample' (M4) marks re-grades from QC resampling;
    // 'llm' (M7) marks votes cast by an LLM judge.
    // Enum is TS-level only — D1 has no CHECK constraint, so no SQL change.
    source: cEnumText<JudgmentSource>("source").notNull(),
    grade: integer("grade").notNull(),
    reason: cText("reason"),
    // M9: optional LLM confidence in [0, 1]; null for human votes and for
    // pre-0015 LLM votes.
    confidence: doublePrecision("confidence"),
    judgeId: cText("judge_id").references(() => users.id),
    // M7: set on source='llm' votes to record which config produced them;
    // null on human/arbitration/reused/resample rows. A real FK (not plain
    // text) so a config still referenced by judgments cannot be deleted.
    llmConfigId: cText("llm_config_id").references(() => llmConfigs.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("judgments_pair_id_idx").on(t.pairId),
    // M8: at most one resample judgment per assignment. The resample
    // recovery path (submitResample) checks for an existing judgment OUTSIDE
    // the write batch, so two concurrent retries of a crashed claim could
    // both pass the check and double-write. This partial unique index is the
    // backstop: the second batch violates it and rolls back atomically
    // (taking the duplicate resample_records row with it). It is scoped to
    // the assignment — NOT to resample_records.pair_id — because a pair may
    // legitimately be resampled again later (a fresh assignment → a fresh
    // record), so a pair-level unique index would break re-resampling.
    uniqueIndex("judgments_assignment_id_resample_unique")
      .on(t.assignmentId)
      .where(sql`source = 'resample' AND assignment_id IS NOT NULL`),
  ],
);

export const arbitrations = pgTable(
  "arbitrations",
  {
    id: cText("id").primaryKey(),
    pairId: cText("pair_id")
      .notNull()
      .references(() => pairs.id),
    arbitratorId: cText("arbitrator_id")
      .notNull()
      .references(() => users.id),
    grade: integer("grade").notNull(),
    reason: cText("reason").notNull(),
    overruledAssignmentIds: cText("overruled_assignment_ids").notNull(),
    // M8: at most one ACTIVE ruling per pair (partial unique index below),
    // the concurrency backstop for two racing arbitration submits. A
    // resample overturn closes the pair's current arbitration episode
    // (active = 0) so a later re-arbitration writes a fresh active row —
    // historical rulings are kept for audit, never rewritten.
    active: integer("active").notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [
    // Partial unique index: at most one ACTIVE arbitration per pair_id;
    // inactive (closed-episode) rows may share the key.
    uniqueIndex("arbitrations_pair_id_active_unique")
      .on(t.pairId)
      .where(sql`active = 1`),
  ],
);

export const goldLabels = pgTable(
  "gold_labels",
  {
    id: cText("id").primaryKey(),
    projectId: cText("project_id")
      .notNull()
      .references(() => projects.id),
    queryId: cText("query_id")
      .notNull()
      .references(() => queries.id),
    productId: cText("product_id").notNull(),
    grade: integer("grade").notNull(),
    // Fingerprint of the snapshot the label was finalized against (M3).
    // Null for pre-M3 labels — reuse detection treats null as stale.
    fingerprint: cText("fingerprint"),
    version: integer("version").notNull().default(1),
    source: cText("source").notNull(),
    active: integer("active").notNull().default(1),
    supersededBy: cText("superseded_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Partial unique index: at most one ACTIVE gold label per
    // (project_id, query_id, product_id); inactive (superseded) rows may
    // share the key. SQLite treats the WHERE clause as written.
    uniqueIndex("gold_labels_active_key_unique")
      .on(t.projectId, t.queryId, t.productId)
      .where(sql`active = 1`),
  ],
);

export const goldenTasks = pgTable("golden_tasks", {
  id: cText("id").primaryKey(),
  projectId: cText("project_id")
    .notNull()
    .references(() => projects.id),
  queryId: cText("query_id")
    .notNull()
    .references(() => queries.id),
  productId: cText("product_id").notNull(),
  grade: integer("grade").notNull(),
  rationale: cText("rationale").notNull(),
  useCount: integer("use_count").notNull().default(0),
  active: integer("active").notNull().default(1),
  createdAt: createdAt(),
});

export const goldenResults = pgTable("golden_results", {
  id: cText("id").primaryKey(),
  goldenTaskId: cText("golden_task_id")
    .notNull()
    .references(() => goldenTasks.id),
  userId: cText("user_id")
    .notNull()
    .references(() => users.id),
  assignmentId: cText("assignment_id").references(() => assignments.id),
  grade: integer("grade").notNull(),
  correct: integer("correct").notNull(),
  // The reason the rater gave (required on low grades). Kept so the
  // my-records history can re-emit it — a null reason on a low grade would
  // otherwise identify the row as a golden probe. Null on pre-0013 rows.
  reason: cText("reason"),
  context: cEnumText<GoldenResultContext>("context").notNull(),
  createdAt: createdAt(),
});

export const raterQualifications = pgTable(
  "rater_qualifications",
  {
    id: cText("id").primaryKey(),
    projectId: cText("project_id")
      .notNull()
      .references(() => projects.id),
    userId: cText("user_id")
      .notNull()
      .references(() => users.id),
    status: cEnumText<RaterQualificationStatus>("status")
      .notNull()
      .default("qualified"),
    examScore: doublePrecision("exam_score"),
    qualifiedAt: ts("qualified_at"),
    suspendedAt: tsNullable("suspended_at"),
    suspendReason: cText("suspend_reason"),
  },
  (t) => [
    uniqueIndex("rater_qualifications_project_id_user_id_unique").on(
      t.projectId,
      t.userId,
    ),
  ],
);

// M6: one row per (round, query) collecting results from the round's search
// source. attempts counts consumption failures; attempts >= 3 marks the job
// permanently failed — TS-level semantics, no DB constraint. Manual retry
// resets attempts/status.
export const fetchJobs = pgTable(
  "fetch_jobs",
  {
    id: cText("id").primaryKey(),
    roundId: cText("round_id")
      .notNull()
      .references(() => evalRounds.id),
    queryId: cText("query_id")
      .notNull()
      .references(() => queries.id),
    status: cEnumText<JobStatus>("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: cText("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("fetch_jobs_round_id_query_id_unique").on(t.roundId, t.queryId)],
);

// M7: one row per (round, pair, llm config) annotation vote. attempts counts
// consumption failures; attempts >= 3 marks the job permanently failed —
// TS-level semantics, no DB constraint. Manual retry resets attempts/status.
// model/prompt_template/prompt_version snapshot the config at enqueue time so
// later model or prompt edits do not rewrite in-flight work.
export const llmJobs = pgTable(
  "llm_jobs",
  {
    id: cText("id").primaryKey(),
    roundId: cText("round_id")
      .notNull()
      .references(() => evalRounds.id),
    pairId: cText("pair_id")
      .notNull()
      .references(() => pairs.id),
    llmConfigId: cText("llm_config_id")
      .notNull()
      .references(() => llmConfigs.id),
    status: cEnumText<JobStatus>("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: cText("error"),
    promptVersion: integer("prompt_version").notNull(),
    // Nullable for pre-0009 rows: consumers fall back to the live config only
    // for those legacy jobs. New jobs snapshot the exact model and template.
    model: cText("model"),
    promptTemplate: cText("prompt_template"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("llm_jobs_round_id_pair_id_llm_config_id_unique").on(
      t.roundId,
      t.pairId,
      t.llmConfigId,
    ),
  ],
);

export const resampleRecords = pgTable("resample_records", {
  id: cText("id").primaryKey(),
  roundId: cText("round_id")
    .notNull()
    .references(() => evalRounds.id),
  pairId: cText("pair_id")
    .notNull()
    .references(() => pairs.id),
  originalGrade: integer("original_grade").notNull(),
  regrade: integer("regrade").notNull(),
  overturned: integer("overturned").notNull(),
  createdAt: createdAt(),
});

// M9: cascade routing decisions. One row per pair_id; secondary_job_id is
// intentionally a plain text reference (no FK) because the fallback endpoint
// deletes llm_jobs rows. This mirrors the audit_logs no-FK precedent.
export const llmCascadeRoutings = pgTable(
  "llm_cascade_routings",
  {
    id: cText("id").primaryKey(),
    pairId: cText("pair_id")
      .notNull()
      .unique()
      .references(() => pairs.id),
    roundId: cText("round_id")
      .notNull()
      .references(() => evalRounds.id),
    decision: cEnumText<CascadeDecision>("decision").notNull(),
    triggers: cText("triggers").notNull().default("[]"),
    primaryConfidence: doublePrecision("primary_confidence"),
    secondaryJobId: cText("secondary_job_id"),
    note: cText("note"),
    createdAt: createdAt(),
  },
  (t) => [index("llm_cascade_routings_round_id_decision_idx").on(t.roundId, t.decision)],
);

// Referenced in lazy `.references(() => …)` callbacks above; importing from
// ./schema (which re-exports this file and ./schema-query-sets) is safe
// because access is deferred.
import { llmConfigs, projects, querySets, searchSources, users } from "./schema";
