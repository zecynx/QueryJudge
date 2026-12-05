import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

const updatedAt = () =>
  integer("updated_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

const capturedAt = () =>
  integer("captured_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

const assignedAt = () =>
  integer("assigned_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

export const queries = sqliteTable(
  "queries",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    text: text("text").notNull(),
    category: text("category"),
    queryType: text("query_type"),
    frequency: integer("frequency"),
    hash: text("hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("queries_project_id_hash_unique").on(t.projectId, t.hash)],
);

export const evalRounds = sqliteTable("eval_rounds", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id),
  name: text("name").notNull(),
  // 'collecting' (M6): the round was created against a search source and its
  // fetch jobs are still running; the consumer flips it to 'draft' when
  // done. syncRoundStatus deliberately never touches 'collecting' rounds.
  // Enum is TS-level only — D1 has no CHECK constraint, so no SQL change.
  status: text("status", {
    enum: ["draft", "rating", "arbitrating", "done", "collecting"],
  })
    .notNull()
    .default("draft"),
  config: text("config").notNull().default("{}"),
  // Nullable (M6): set for rounds collected from a search source; null for
  // file-imported rounds.
  searchSourceId: text("search_source_id").references(() => searchSources.id),
  // Nullable: set when the round draws its queries from a query set; null
  // for rounds populated without one. Lazy-referenced like search_source_id.
  querySetId: text("query_set_id").references(() => querySets.id),
  createdAt: createdAt(),
});

export const productSnapshots = sqliteTable(
  "product_snapshots",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    productId: text("product_id").notNull(),
    title: text("title").notNull(),
    category: text("category"),
    imageUrl: text("image_url"),
    price: text("price"),
    attrs: text("attrs"),
    fingerprint: text("fingerprint").notNull(),
    capturedAt: capturedAt(),
    roundId: text("round_id").references(() => evalRounds.id),
  },
  (t) => [
    uniqueIndex("product_snapshots_round_id_product_id_unique").on(
      t.roundId,
      t.productId,
    ),
  ],
);

export const pairs = sqliteTable(
  "pairs",
  {
    id: text("id").primaryKey(),
    roundId: text("round_id")
      .notNull()
      .references(() => evalRounds.id),
    queryId: text("query_id")
      .notNull()
      .references(() => queries.id),
    productId: text("product_id").notNull(),
    snapshotId: text("snapshot_id")
      .notNull()
      .references(() => productSnapshots.id),
    rank: integer("rank").notNull(),
    // 'invalidated' (M3) marks pairs held in the invalidation review queue.
    // Enum is TS-level only — D1 has no CHECK constraint, so no SQL change.
    status: text("status", {
      enum: ["pending", "rating", "arbitration", "finalized", "invalidated"],
    })
      .notNull()
      .default("pending"),
    reuseFlag: integer("reuse_flag").notNull().default(0),
    // Invalidation staging (M3): previous gold label's grade/fingerprint,
    // recorded when the pair is flagged 'invalidated'; cleared on rejudge.
    prevGrade: integer("prev_grade"),
    prevFingerprint: text("prev_fingerprint"),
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

export const assignments = sqliteTable(
  "assignments",
  {
    id: text("id").primaryKey(),
    // Nullable (M4): golden/exam assignments are bound to a golden task
    // instead of a pair.
    pairId: text("pair_id").references(() => pairs.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", {
      enum: ["initial", "resample", "exam", "golden"],
    })
      .notNull()
      .default("initial"),
    seq: integer("seq").notNull(),
    status: text("status", {
      enum: ["assigned", "submitted", "expired"],
    })
      .notNull()
      .default("assigned"),
    assignedAt: assignedAt(),
    submittedAt: integer("submitted_at", { mode: "timestamp" }),
    goldenTaskId: text("golden_task_id").references(() => goldenTasks.id),
    // Nullable (M4 final review): in-task golden assignments belong to the
    // rating round selected for this dispatch. Exams and unrated golden work
    // stay unattributed and never enter round QC.
    roundId: text("round_id").references(() => evalRounds.id),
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

export const judgments = sqliteTable(
  "judgments",
  {
    id: text("id").primaryKey(),
    pairId: text("pair_id")
      .notNull()
      .references(() => pairs.id),
    assignmentId: text("assignment_id").references(() => assignments.id),
    // 'reused' (M3) marks judgments written by automatic label reuse;
    // 'resample' (M4) marks re-grades from QC resampling;
    // 'llm' (M7) marks votes cast by an LLM judge.
    // Enum is TS-level only — D1 has no CHECK constraint, so no SQL change.
    source: text("source", {
      enum: ["human", "arbitration", "reused", "resample", "llm"],
    }).notNull(),
    grade: integer("grade").notNull(),
    reason: text("reason"),
    // M9: optional LLM confidence in [0, 1]; null for human votes and for
    // pre-0015 LLM votes.
    confidence: real("confidence"),
    judgeId: text("judge_id").references(() => users.id),
    // M7: set on source='llm' votes to record which config produced them;
    // null on human/arbitration/reused/resample rows. A real FK (not plain
    // text) so a config still referenced by judgments cannot be deleted.
    llmConfigId: text("llm_config_id").references(() => llmConfigs.id),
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

export const arbitrations = sqliteTable(
  "arbitrations",
  {
    id: text("id").primaryKey(),
    pairId: text("pair_id")
      .notNull()
      .references(() => pairs.id),
    arbitratorId: text("arbitrator_id")
      .notNull()
      .references(() => users.id),
    grade: integer("grade").notNull(),
    reason: text("reason").notNull(),
    overruledAssignmentIds: text("overruled_assignment_ids").notNull(),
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

export const goldLabels = sqliteTable(
  "gold_labels",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    queryId: text("query_id")
      .notNull()
      .references(() => queries.id),
    productId: text("product_id").notNull(),
    grade: integer("grade").notNull(),
    // Fingerprint of the snapshot the label was finalized against (M3).
    // Null for pre-M3 labels — reuse detection treats null as stale.
    fingerprint: text("fingerprint"),
    version: integer("version").notNull().default(1),
    source: text("source").notNull(),
    active: integer("active").notNull().default(1),
    supersededBy: text("superseded_by"),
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

export const goldenTasks = sqliteTable("golden_tasks", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id),
  queryId: text("query_id")
    .notNull()
    .references(() => queries.id),
  productId: text("product_id").notNull(),
  grade: integer("grade").notNull(),
  rationale: text("rationale").notNull(),
  useCount: integer("use_count").notNull().default(0),
  active: integer("active").notNull().default(1),
  createdAt: createdAt(),
});

export const goldenResults = sqliteTable("golden_results", {
  id: text("id").primaryKey(),
  goldenTaskId: text("golden_task_id")
    .notNull()
    .references(() => goldenTasks.id),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  assignmentId: text("assignment_id").references(() => assignments.id),
  grade: integer("grade").notNull(),
  correct: integer("correct").notNull(),
  // The reason the rater gave (required on low grades). Kept so the
  // my-records history can re-emit it — a null reason on a low grade would
  // otherwise identify the row as a golden probe. Null on pre-0013 rows.
  reason: text("reason"),
  context: text("context", { enum: ["exam", "in_task"] }).notNull(),
  createdAt: createdAt(),
});

export const raterQualifications = sqliteTable(
  "rater_qualifications",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    status: text("status", { enum: ["qualified", "suspended"] })
      .notNull()
      .default("qualified"),
    examScore: real("exam_score"),
    qualifiedAt: integer("qualified_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    suspendedAt: integer("suspended_at", { mode: "timestamp" }),
    suspendReason: text("suspend_reason"),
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
export const fetchJobs = sqliteTable(
  "fetch_jobs",
  {
    id: text("id").primaryKey(),
    roundId: text("round_id")
      .notNull()
      .references(() => evalRounds.id),
    queryId: text("query_id")
      .notNull()
      .references(() => queries.id),
    status: text("status", { enum: ["pending", "success", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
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
export const llmJobs = sqliteTable(
  "llm_jobs",
  {
    id: text("id").primaryKey(),
    roundId: text("round_id")
      .notNull()
      .references(() => evalRounds.id),
    pairId: text("pair_id")
      .notNull()
      .references(() => pairs.id),
    llmConfigId: text("llm_config_id")
      .notNull()
      .references(() => llmConfigs.id),
    status: text("status", { enum: ["pending", "success", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    promptVersion: integer("prompt_version").notNull(),
    // Nullable for pre-0009 rows: consumers fall back to the live config only
    // for those legacy jobs. New jobs snapshot the exact model and template.
    model: text("model"),
    promptTemplate: text("prompt_template"),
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

export const resampleRecords = sqliteTable("resample_records", {
  id: text("id").primaryKey(),
  roundId: text("round_id")
    .notNull()
    .references(() => evalRounds.id),
  pairId: text("pair_id")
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
export const llmCascadeRoutings = sqliteTable(
  "llm_cascade_routings",
  {
    id: text("id").primaryKey(),
    pairId: text("pair_id")
      .notNull()
      .unique()
      .references(() => pairs.id),
    roundId: text("round_id")
      .notNull()
      .references(() => evalRounds.id),
    decision: text("decision", {
      enum: ["finalize_single", "escalate"],
    }).notNull(),
    triggers: text("triggers").notNull().default("[]"),
    primaryConfidence: real("primary_confidence"),
    secondaryJobId: text("secondary_job_id"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("llm_cascade_routings_round_id_decision_idx").on(t.roundId, t.decision)],
);

// Referenced in lazy `.references(() => …)` callbacks above; importing from
// ./schema (which re-exports this file and ./schema-query-sets) is safe
// because access is deferred.
import { llmConfigs, projects, querySets, searchSources, users } from "./schema";