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

export * from "./schema-judging";
