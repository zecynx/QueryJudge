import { sql } from "drizzle-orm";
import {
  index,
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

const capturedAt = () =>
  integer("captured_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`);

const assignedAt = () =>
  integer("assigned_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`);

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
  status: text("status", {
    enum: ["draft", "rating", "arbitrating", "done"],
  })
    .notNull()
    .default("draft"),
  config: text("config").notNull().default("{}"),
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
    pairId: text("pair_id")
      .notNull()
      .references(() => pairs.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull().default("initial"),
    seq: integer("seq").notNull(),
    status: text("status", {
      enum: ["assigned", "submitted", "expired"],
    })
      .notNull()
      .default("assigned"),
    assignedAt: assignedAt(),
    submittedAt: integer("submitted_at", { mode: "timestamp" }),
  },
  (t) => [uniqueIndex("assignments_pair_id_user_id_unique").on(t.pairId, t.userId)],
);

export const judgments = sqliteTable(
  "judgments",
  {
    id: text("id").primaryKey(),
    pairId: text("pair_id")
      .notNull()
      .references(() => pairs.id),
    assignmentId: text("assignment_id").references(() => assignments.id),
    // 'reused' (M3) marks judgments written by automatic label reuse.
    // Enum is TS-level only — D1 has no CHECK constraint, so no SQL change.
    source: text("source", { enum: ["human", "arbitration", "reused"] }).notNull(),
    grade: integer("grade").notNull(),
    reason: text("reason"),
    judgeId: text("judge_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("judgments_pair_id_idx").on(t.pairId)],
);

export const arbitrations = sqliteTable("arbitrations", {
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
  createdAt: createdAt(),
});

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

// Referenced in lazy `.references(() => …)` callbacks above; importing from
// ./schema (which re-exports this file) is safe because access is deferred.
import { projects, users } from "./schema";
