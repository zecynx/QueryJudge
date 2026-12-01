import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`);

// A named, project-scoped collection of queries drawn from the library —
// the unit later tasks sample evaluation rounds from. spec is the JSON
// sampling recipe (size, strata, …); method records which sampler produced
// the set. 'badcase_collect' and 'targeted' are phase-2 reserved enum values:
// the v1 creation route only accepts random/stratified/pps. parent_set_id is
// a nullable self-FK reserved for phase-2 forking — always null in v1.
export const querySets = sqliteTable(
  "query_sets",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    description: text("description"),
    method: text("method", {
      enum: ["random", "stratified", "pps", "badcase_collect", "targeted"],
    }).notNull(),
    spec: text("spec").notNull(),
    parentSetId: text("parent_set_id").references(
      (): AnySQLiteColumn => querySets.id,
    ),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("query_sets_project_id_created_at_idx").on(t.projectId, t.createdAt),
  ],
);

// One row per query in a set. inclusion_prob is the query's sampling
// probability (1 for census/manual picks) so downstream estimators can
// reweight. stratum records the stratum the query was drawn from under
// stratified sampling; null otherwise. source 'sampled' is the v1 default —
// the other enum values are phase-2 reserved origins. source_round_id /
// note carry phase-2 provenance (e.g. which round surfaced a badcase).
export const querySetMembers = sqliteTable(
  "query_set_members",
  {
    querySetId: text("query_set_id")
      .notNull()
      .references(() => querySets.id),
    queryId: text("query_id")
      .notNull()
      .references(() => queries.id),
    stratum: text("stratum"),
    inclusionProb: real("inclusion_prob").notNull(),
    source: text("source", {
      enum: [
        "sampled",
        "badcase_low_ndcg",
        "arbitration_overturn",
        "resample_overturn",
        "manual",
      ],
    })
      .notNull()
      .default("sampled"),
    sourceRoundId: text("source_round_id"),
    note: text("note"),
  },
  (t) => [
    primaryKey({ columns: [t.querySetId, t.queryId] }),
    index("query_set_members_query_set_id_idx").on(t.querySetId),
    index("query_set_members_query_id_idx").on(t.queryId),
  ],
);

export type QuerySet = typeof querySets.$inferSelect;
export type QuerySetMember = typeof querySetMembers.$inferSelect;

// Referenced in lazy `.references(() => …)` callbacks above; importing from
// ./schema (which re-exports this file) is safe because access is deferred —
// the same pattern schema-judging.ts uses for ./schema. Never import
// ./schema-judging from here: queries arrives via ./schema's re-export.
import { projects, queries } from "./schema";
