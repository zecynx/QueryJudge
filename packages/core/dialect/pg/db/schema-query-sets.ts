import {
  customType,
  doublePrecision,
  index,
  pgTable,
  primaryKey,
  timestamp,
  type AnyPgColumn,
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

type QuerySetMethod =
  | "random"
  | "stratified"
  | "pps"
  | "badcase_collect"
  | "targeted";
type QuerySetMemberSource =
  | "sampled"
  | "badcase_low_ndcg"
  | "arbitration_overturn"
  | "resample_overturn"
  | "manual";

const ts = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 0, mode: "date" })
    .notNull()
    .defaultNow()
    .$defaultFn(dbNow);

const createdAt = () => ts("created_at");

// A named, project-scoped collection of queries drawn from the library —
// the unit later tasks sample evaluation rounds from. spec is the JSON
// sampling recipe (size, strata, …); method records which sampler produced
// the set. 'badcase_collect' and 'targeted' are phase-2 reserved enum values:
// the v1 creation route only accepts random/stratified/pps. parent_set_id is
// a nullable self-FK reserved for phase-2 forking — always null in v1.
export const querySets = pgTable(
  "query_sets",
  {
    id: cText("id").primaryKey(),
    projectId: cText("project_id")
      .notNull()
      .references(() => projects.id),
    name: cText("name").notNull(),
    description: cText("description"),
    method: cEnumText<QuerySetMethod>("method").notNull(),
    spec: cText("spec").notNull(),
    parentSetId: cText("parent_set_id").references(
      (): AnyPgColumn => querySets.id,
    ),
    createdBy: cText("created_by").notNull(),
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
export const querySetMembers = pgTable(
  "query_set_members",
  {
    querySetId: cText("query_set_id")
      .notNull()
      .references(() => querySets.id),
    queryId: cText("query_id")
      .notNull()
      .references(() => queries.id),
    stratum: cText("stratum"),
    inclusionProb: doublePrecision("inclusion_prob").notNull(),
    source: cEnumText<QuerySetMemberSource>("source")
      .notNull()
      .default("sampled"),
    sourceRoundId: cText("source_round_id"),
    note: cText("note"),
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
// ./schema (which re-exports this file and ./schema-judging) is safe because
// access is deferred. Never import ./schema-judging from here: queries
// arrives via ./schema's re-export.
import { projects, queries } from "./schema";
