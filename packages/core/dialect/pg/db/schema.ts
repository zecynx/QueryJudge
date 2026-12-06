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

export type UserStatus = "active" | "disabled";
export type MembershipRole =
  | "tenant_admin"
  | "project_manager"
  | "rater"
  | "arbitrator";
type SearchSourceType = "generic" | "elasticsearch" | "solr";
type LlmProvider = "openai_compatible" | "workers_ai";
type LlmCalibrationRunStatus = "running" | "done";
type LlmCalibrationItemStatus = "pending" | "done" | "failed";

const ts = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 0, mode: "date" })
    .notNull()
    .defaultNow()
    .$defaultFn(dbNow);

const createdAt = () => ts("created_at");

const updatedAt = () => ts("updated_at");

export const setupState = pgTable("setup_state", {
  id: cText("id").primaryKey(),
  createdAt: createdAt(),
});

export const tenants = pgTable("tenants", {
  id: cText("id").primaryKey(),
  name: cText("name").notNull(),
  createdAt: createdAt(),
});

export const users = pgTable("users", {
  id: cText("id").primaryKey(),
  tenantId: cText("tenant_id")
    .notNull()
    .references(() => tenants.id),
  email: cText("email").notNull().unique(),
  name: cText("name").notNull(),
  passwordHash: cText("password_hash").notNull(),
  status: cEnumText<UserStatus>("status").notNull().default("active"),
  createdAt: createdAt(),
});

export const projects = pgTable("projects", {
  id: cText("id").primaryKey(),
  tenantId: cText("tenant_id").notNull(),
  name: cText("name").notNull(),
  gradingConfig: cText("grading_config").notNull().default('{"levels":4}'),
  fingerprintFields: cText("fingerprint_fields")
    .notNull()
    .default('["title","category","image_url","price"]'),
  dispatchConfig: cText("dispatch_config").notNull().default("{}"),
  qcConfig: cText("qc_config").notNull().default("{}"),
  createdAt: createdAt(),
});

export const memberships = pgTable(
  "memberships",
  {
    id: cText("id").primaryKey(),
    userId: cText("user_id")
      .notNull()
      .references(() => users.id),
    tenantId: cText("tenant_id").notNull(),
    role: cEnumText<MembershipRole>("role").notNull(),
    // null = tenant-level role
    projectId: cText("project_id").references(() => projects.id),
    createdAt: createdAt(),
  },
  (t) => [
    // Postgres treats NULLs as distinct in unique indexes, so map NULL
    // project_id to '' to enforce one same-role membership per user per scope.
    uniqueIndex("memberships_user_id_role_project_id_unique").on(
      t.userId,
      t.role,
      sql`COALESCE(${t.projectId}, '')`,
    ),
  ],
);

// M9a: Bearer API tokens. Only a hash of the token is stored;
// `prefix` is the non-secret display prefix. last_used_at/revoked_at are
// nullable so active tokens start with both unset.
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: cText("id").primaryKey(),
    tenantId: cText("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: cText("user_id")
      .notNull()
      .references(() => users.id),
    name: cText("name").notNull(),
    tokenHash: cText("token_hash").notNull(),
    prefix: cText("prefix").notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", {
      withTimezone: true,
      precision: 0,
      mode: "date",
    }),
    revokedAt: timestamp("revoked_at", {
      withTimezone: true,
      precision: 0,
      mode: "date",
    }),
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
export const searchSources = pgTable("search_sources", {
  id: cText("id").primaryKey(),
  projectId: cText("project_id")
    .notNull()
    .references(() => projects.id),
  name: cText("name").notNull(),
  type: cEnumText<SearchSourceType>("type").notNull(),
  endpoint: cText("endpoint").notNull(),
  authConfig: cText("auth_config").notNull(),
  requestTpl: cText("request_tpl").notNull(),
  responseMap: cText("response_map").notNull(),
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
export const llmConfigs = pgTable(
  "llm_configs",
  {
    id: cText("id").primaryKey(),
    projectId: cText("project_id")
      .notNull()
      .references(() => projects.id),
    name: cText("name").notNull(),
    provider: cEnumText<LlmProvider>("provider").notNull(),
    // Nullable: openai_compatible requires an endpoint (route-level zod);
    // workers_ai runs against the AI binding and stores none.
    endpoint: cText("endpoint"),
    model: cText("model").notNull(),
    apiKey: cText("api_key"),
    enabled: integer("enabled").notNull().default(1),
    promptTemplate: cText("prompt_template").notNull(),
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
export const llmCalibrationRuns = pgTable("llm_calibration_runs", {
  id: cText("id").primaryKey(),
  projectId: cText("project_id")
    .notNull()
    .references(() => projects.id),
  llmConfigId: cText("llm_config_id")
    .notNull()
    .references(() => llmConfigs.id),
  status: cEnumText<LlmCalibrationRunStatus>("status").notNull().default("running"),
  promptVersion: integer("prompt_version").notNull(),
  model: cText("model").notNull(),
  // Nullable for pre-0009 runs; legacy consumption falls back to live config.
  promptTemplate: cText("prompt_template"),
  // M9: optional calibration metrics and the confidence gate used.
  kappa: doublePrecision("kappa"),
  ece: doublePrecision("ece"),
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
export const llmCalibrationItems = pgTable(
  "llm_calibration_items",
  {
    id: cText("id").primaryKey(),
    runId: cText("run_id")
      .notNull()
      .references(() => llmCalibrationRuns.id),
    goldenTaskId: cText("golden_task_id")
      .notNull()
      .references(() => goldenTasks.id),
    status: cEnumText<LlmCalibrationItemStatus>("status")
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    expectedGrade: integer("expected_grade").notNull(),
    llmGrade: integer("llm_grade"),
    correct: integer("correct"),
    reason: cText("reason"),
    // M9: optional LLM confidence in [0, 1] captured during calibration.
    confidence: doublePrecision("confidence"),
    error: cText("error"),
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
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: cText("id").primaryKey(),
    tenantId: cText("tenant_id").notNull(),
    // Null for tenant-level actions (member management).
    projectId: cText("project_id"),
    // Null for system actions (e.g. the hourly cron recovery).
    userId: cText("user_id"),
    action: cText("action").notNull(),
    entity: cText("entity").notNull(),
    entityId: cText("entity_id"),
    detail: cText("detail"),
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
