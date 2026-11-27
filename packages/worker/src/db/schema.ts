import { sql } from "drizzle-orm";
import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`);

const updatedAt = () =>
  integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`);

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

export * from "./schema-judging";
