import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { dbNow } from "./time";

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(dbNow);

const updatedAt = () =>
  integer("updated_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(dbNow);

export const setupState = sqliteTable("setup_state", {
  id: text("id").primaryKey(),
  createdAt: createdAt(),
});

export const tenants = sqliteTable("tenants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  status: text("status", { enum: ["active", "disabled"] })
    .notNull()
    .default("active"),
  createdAt: createdAt(),
});

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  gradingConfig: text("grading_config").notNull().default('{"levels":4}'),
  fingerprintFields: text("fingerprint_fields")
    .notNull()
    .default('["title","category","image_url","price"]'),
  dispatchConfig: text("dispatch_config").notNull().default("{}"),
  qcConfig: text("qc_config").notNull().default("{}"),
  createdAt: createdAt(),
});

export const memberships = sqliteTable(
  "memberships",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    tenantId: text("tenant_id").notNull(),
    role: text("role", {
      enum: ["tenant_admin", "project_manager", "rater", "arbitrator"],
    }).notNull(),
    // null = tenant-level role
    projectId: text("project_id").references(() => projects.id),
    createdAt: createdAt(),
  },
  (t) => [
    // SQLite treats NULLs as distinct in unique indexes, so map NULL
    // project_id to '' to enforce one same-role membership per user per scope.
    // (CASE instead of coalesce because drizzle-kit splits index expressions
    // on commas.)
    uniqueIndex("memberships_user_id_role_project_id_unique").on(
      t.userId,
      t.role,
      sql`case when ${t.projectId} is null then '' else ${t.projectId} end`,
    ),
  ],
);

export type MembershipRole = (typeof memberships.role.enumValues)[number];

// M9a: Bearer API tokens. Only a hash of the token is stored;
// `prefix` is the non-secret display prefix. last_used_at/revoked_at are
// nullable so active tokens start with both unset.
export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    prefix: text("prefix").notNull(),
    createdAt: createdAt(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp" }),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
  },
  (t) => [
    uniqueIndex("api_tokens_token_hash_unique").on(t.tokenHash),
    index("api_tokens_user_id_idx").on(t.userId),
    index("api_tokens_tenant_id_idx").on(t.tenantId),
  ],
);

// M6: external search source bound to a project. auth_config stores the
// credential JSON encrypted at rest ("enc:v1:…", see Task 2); request_tpl
// and response_map are JSON blobs describing the connector's request
// template and response mapping. eval_rounds.search_source_id (judging
// domain) points here.
export const searchSources = sqliteTable("search_sources", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id),
  name: text("name").notNull(),
  type: text("type", { enum: ["generic", "elasticsearch", "solr"] }).notNull(),
  endpoint: text("endpoint").notNull(),
  authConfig: text("auth_config").notNull(),
  requestTpl: text("request_tpl").notNull(),
  responseMap: text("response_map").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// M7: an LLM judge configuration bound to a project (multiple per project,
// so the project_id index is NOT unique). api_key stores the credential
// encrypted at rest ("enc:v1:…", same scheme as search_sources.auth_config —
// see src/crypto/credentials.ts); null for workers_ai configs and keyless
// endpoints. prompt_version increments automatically whenever
// prompt_template changes (the PATCH route enforces this); llm_jobs and
// calibration runs snapshot it at creation time.
export const llmConfigs = sqliteTable(
  "llm_configs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    provider: text("provider", {
      enum: ["openai_compatible", "workers_ai"],
    }).notNull(),
    // Nullable: openai_compatible requires an endpoint (route-level zod);
    // workers_ai runs against the AI binding and stores none.
    endpoint: text("endpoint"),
    model: text("model").notNull(),
    apiKey: text("api_key"),
    enabled: integer("enabled").notNull().default(1),
    promptTemplate: text("prompt_template").notNull(),
    promptVersion: integer("prompt_version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("llm_configs_project_id_idx").on(t.projectId)],
);

// M7: one calibration run per (config, trigger) — scores the config against
// the project's active golden tasks to support model selection (§6.3).
// model, prompt_template, and prompt_version are snapshots so later config
// edits do not rewrite history or change in-flight consumption.
export const llmCalibrationRuns = sqliteTable("llm_calibration_runs", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id),
  llmConfigId: text("llm_config_id")
    .notNull()
    .references(() => llmConfigs.id),
  status: text("status", { enum: ["running", "done"] })
    .notNull()
    .default("running"),
  promptVersion: integer("prompt_version").notNull(),
  model: text("model").notNull(),
  // Nullable for pre-0009 runs; legacy consumption falls back to live config.
  promptTemplate: text("prompt_template"),
  // M9: optional calibration metrics and the confidence gate used.
  kappa: real("kappa"),
  ece: real("ece"),
  confidenceGate: integer("confidence_gate"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("llm_calibration_runs_gate_lookup_idx").on(
    t.llmConfigId,
    t.status,
    t.model,
    t.promptVersion,
    t.createdAt,
  ),
]);

// M7: one item per golden task in a calibration run. attempts counts
// consumption failures — TS-level semantics like fetch_jobs, no DB
// constraint. llm_grade/correct/reason stay null until the consumer writes
// the model's answer back.
export const llmCalibrationItems = sqliteTable(
  "llm_calibration_items",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => llmCalibrationRuns.id),
    goldenTaskId: text("golden_task_id")
      .notNull()
      .references(() => goldenTasks.id),
    status: text("status", { enum: ["pending", "done", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    expectedGrade: integer("expected_grade").notNull(),
    llmGrade: integer("llm_grade"),
    correct: integer("correct"),
    reason: text("reason"),
    // M9: optional LLM confidence in [0, 1] captured during calibration.
    confidence: real("confidence"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("llm_calibration_items_run_id_golden_task_id_unique").on(
      t.runId,
      t.goldenTaskId,
    ),
  ],
);

// M8: append-only audit trail (§11). One row per auditable action; detail is
// a JSON blob of non-sensitive metadata (never credentials or passwords).
// Deliberately NO foreign keys: audit rows must survive the deletion of the
// entities they describe, and must never block a business delete.
export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    // Null for tenant-level actions (member management).
    projectId: text("project_id"),
    // Null for system actions (e.g. the hourly cron recovery).
    userId: text("user_id"),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: text("entity_id"),
    detail: text("detail"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_logs_tenant_id_created_at_idx").on(t.tenantId, t.createdAt),
    index("audit_logs_project_id_created_at_idx").on(t.projectId, t.createdAt),
  ],
);

export * from "./schema-judging";

// Referenced in a lazy `.references(() => …)` callback above; importing from
// ./schema-judging (which this file re-exports) is safe because access is
// deferred — the same pattern schema-judging.ts uses for ./schema.
import { goldenTasks } from "./schema-judging";

export * from "./schema-query-sets";
