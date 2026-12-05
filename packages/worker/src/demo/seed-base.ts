import { eq, inArray, or } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { SEARCH_SOURCE_PRESETS } from "../connector/presets";
import type { DrizzleDb } from "../db/client";
import { unitOfWork } from "../db/unit-of-work";
import {
  apiTokens,
  arbitrations,
  assignments,
  auditLogs,
  evalRounds,
  fetchJobs,
  goldenResults,
  goldenTasks,
  goldLabels,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmCascadeRoutings,
  llmConfigs,
  llmJobs,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  querySetMembers,
  querySets,
  raterQualifications,
  resampleRecords,
  searchSources,
  setupState,
  tenants,
  users,
} from "../db/schema";
import { queryHash } from "../judging/fingerprint";
import { drawSample, type LibraryQuery, type SamplingSpec } from "../judging/sampling";
import type { PasswordHasher } from "../runtime/services";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_USER_ID,
  DEMO_ARBITRATOR_ID,
  DEMO_PASSWORD,
  DEMO_PROJECT_ID,
  DEMO_QUERY_SET_BENCHMARK_ID,
  DEMO_RATER_EMAIL,
  DEMO_RATER_IDS,
  DEMO_RATER_USER_ID,
  DEMO_TENANT_ID,
} from "./constants";
import { DEMO_QUERIES } from "./fixtures";

/** D1 batch statements are chunked to stay well under statement limits. */
const BATCH_SIZE = 50;

/** Builds one batch statement from the transaction handle it must run on. */
export type StatementBuilder = (tx: DrizzleDb) => BatchItem<"sqlite">;

export async function batchInChunks(
  db: DrizzleDb,
  build: () => readonly StatementBuilder[],
): Promise<void> {
  const builders = build();
  for (let i = 0; i < builders.length; i += BATCH_SIZE) {
    const chunk = builders.slice(i, i + BATCH_SIZE);
    await unitOfWork(db, (tx) => chunk.map((build) => build(tx)));
  }
}

/**
 * Deletes every row belonging to the demo tenant — including anything a
 * visitor created during an interactive session (their projects carry random
 * ids, so scoping is by tenant, never by the fixed seed ids). FK-safe order:
 * children before parents. Subqueries (not materialized id lists) keep every
 * statement under D1's bound-parameter limit. setup_state is deliberately
 * kept so public registration stays closed across the whole reseed.
 */
export async function wipeDemoTenant(db: DrizzleDb): Promise<void> {
  await unitOfWork(db, (tx) => {
    const projectIds = tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.tenantId, DEMO_TENANT_ID));
    const roundIds = tx
      .select({ id: evalRounds.id })
      .from(evalRounds)
      .where(inArray(evalRounds.projectId, projectIds));
    const pairIds = tx.select({ id: pairs.id }).from(pairs).where(inArray(pairs.roundId, roundIds));
    const setIds = tx
      .select({ id: querySets.id })
      .from(querySets)
      .where(inArray(querySets.projectId, projectIds));
    const goldenTaskIds = tx
      .select({ id: goldenTasks.id })
      .from(goldenTasks)
      .where(inArray(goldenTasks.projectId, projectIds));
    const runIds = tx
      .select({ id: llmCalibrationRuns.id })
      .from(llmCalibrationRuns)
      .where(inArray(llmCalibrationRuns.projectId, projectIds));
    const userIds = tx.select({ id: users.id }).from(users).where(eq(users.tenantId, DEMO_TENANT_ID));

    return [
      tx.delete(resampleRecords).where(inArray(resampleRecords.roundId, roundIds)),
      tx.delete(llmCalibrationItems).where(inArray(llmCalibrationItems.runId, runIds)),
      tx.delete(llmCalibrationRuns).where(inArray(llmCalibrationRuns.projectId, projectIds)),
      tx.delete(llmJobs).where(inArray(llmJobs.roundId, roundIds)),
      // llm_cascade_routings references both pairs and eval_rounds, so a
      // visitor-created cascade round otherwise wedges the reseed on the FK.
      tx.delete(llmCascadeRoutings).where(inArray(llmCascadeRoutings.roundId, roundIds)),
      tx.delete(fetchJobs).where(inArray(fetchJobs.roundId, roundIds)),
      tx.delete(goldenResults).where(inArray(goldenResults.goldenTaskId, goldenTaskIds)),
      tx.delete(judgments).where(inArray(judgments.pairId, pairIds)),
      tx.delete(arbitrations).where(inArray(arbitrations.pairId, pairIds)),
      // assignments.golden_task_id references golden_tasks, so assignments go
      // first — a visitor's golden rating session otherwise wedges the wipe
      // (and the daily reseed with it) on the FK.
      tx
        .delete(assignments)
        .where(
          or(
            inArray(assignments.pairId, pairIds),
            inArray(assignments.goldenTaskId, goldenTaskIds),
            inArray(assignments.userId, userIds),
          ),
        ),
      tx.delete(goldenTasks).where(inArray(goldenTasks.projectId, projectIds)),
      tx.delete(pairs).where(inArray(pairs.roundId, roundIds)),
      tx.delete(productSnapshots).where(inArray(productSnapshots.projectId, projectIds)),
      tx.delete(evalRounds).where(inArray(evalRounds.projectId, projectIds)),
      // eval_rounds.query_set_id references query_sets, so the rounds delete
      // must land first; query_set_members references both query_sets and
      // queries, so members go before their set and before the queries
      // delete. A visitor-drawn set otherwise wedges the reseed on the FK.
      tx.delete(querySetMembers).where(inArray(querySetMembers.querySetId, setIds)),
      tx.delete(querySets).where(inArray(querySets.projectId, projectIds)),
      tx.delete(goldLabels).where(inArray(goldLabels.projectId, projectIds)),
      tx.delete(queries).where(inArray(queries.projectId, projectIds)),
      tx.delete(searchSources).where(inArray(searchSources.projectId, projectIds)),
      tx.delete(llmConfigs).where(inArray(llmConfigs.projectId, projectIds)),
      tx.delete(raterQualifications).where(inArray(raterQualifications.projectId, projectIds)),
      tx.delete(auditLogs).where(eq(auditLogs.tenantId, DEMO_TENANT_ID)),
      // api_tokens references users and tenants; a demo tenant token left
      // behind otherwise wedges the users delete and the whole reseed.
      tx.delete(apiTokens).where(eq(apiTokens.tenantId, DEMO_TENANT_ID)),
      tx.delete(memberships).where(eq(memberships.tenantId, DEMO_TENANT_ID)),
      tx.delete(users).where(eq(users.tenantId, DEMO_TENANT_ID)),
      tx.delete(projects).where(eq(projects.tenantId, DEMO_TENANT_ID)),
      tx.delete(tenants).where(eq(tenants.id, DEMO_TENANT_ID)),
    ];
  });
}

const RATER_NAMES = ["林晓雨", "陈志远", "王雅琴"] as const;
const ARBITRATOR_NAME = "周正明";
/** Fake users can never log in: argon2 verify against this fails closed. */
const NO_LOGIN_HASH = "demo-no-login";

/**
 * Wipes the demo tenant and inserts the base fixture: tenant, users,
 * memberships (two loginable demo accounts — a pure rater and a
 * project_manager + arbitrator admin, never tenant_admin), the demo
 * project, the query library, and rater qualifications. Round/judgment
 * data is layered on by seed-rounds.ts.
 */
export async function seedDemoBase(
  db: DrizzleDb,
  passwords: PasswordHasher,
): Promise<void> {
  await wipeDemoTenant(db);

  const passwordHash = await passwords.hash(DEMO_PASSWORD);

  await batchInChunks(db, () => [
    (tx: DrizzleDb) => tx.insert(tenants).values({ id: DEMO_TENANT_ID, name: "演示租户" }),
    (tx: DrizzleDb) => tx.insert(users).values({
      id: DEMO_RATER_USER_ID,
      tenantId: DEMO_TENANT_ID,
      email: DEMO_RATER_EMAIL,
      name: "演示标注员",
      passwordHash,
    }),
    (tx: DrizzleDb) => tx.insert(users).values({
      id: DEMO_ADMIN_USER_ID,
      tenantId: DEMO_TENANT_ID,
      email: DEMO_ADMIN_EMAIL,
      name: "演示管理员",
      passwordHash,
    }),
    ...DEMO_RATER_IDS.map((id, i) =>
      (tx: DrizzleDb) => tx.insert(users).values({
        id,
        tenantId: DEMO_TENANT_ID,
        email: `rater${i + 1}@queryjudge.dev`,
        name: RATER_NAMES[i],
        passwordHash: NO_LOGIN_HASH,
      }),
    ),
    (tx: DrizzleDb) => tx.insert(users).values({
      id: DEMO_ARBITRATOR_ID,
      tenantId: DEMO_TENANT_ID,
      email: "arbitrator@queryjudge.dev",
      name: ARBITRATOR_NAME,
      passwordHash: NO_LOGIN_HASH,
    }),
    // Demo accounts: the rater rates; the admin runs the full evaluation
    // workflow (rounds, arbitration, configs) without member management.
    (tx: DrizzleDb) => tx.insert(memberships).values({
      id: "demo-m-rater-login",
      userId: DEMO_RATER_USER_ID,
      tenantId: DEMO_TENANT_ID,
      role: "rater",
    }),
    (tx: DrizzleDb) => tx.insert(memberships).values({
      id: "demo-m-pm",
      userId: DEMO_ADMIN_USER_ID,
      tenantId: DEMO_TENANT_ID,
      role: "project_manager",
    }),
    (tx: DrizzleDb) => tx.insert(memberships).values({
      id: "demo-m-arbitrator",
      userId: DEMO_ADMIN_USER_ID,
      tenantId: DEMO_TENANT_ID,
      role: "arbitrator",
    }),
    ...DEMO_RATER_IDS.map((id, i) =>
      (tx: DrizzleDb) => tx.insert(memberships).values({
        id: `demo-m-rater-${i + 1}`,
        userId: id,
        tenantId: DEMO_TENANT_ID,
        role: "rater",
      }),
    ),
    (tx: DrizzleDb) => tx.insert(memberships).values({
      id: "demo-m-arbitrator-1",
      userId: DEMO_ARBITRATOR_ID,
      tenantId: DEMO_TENANT_ID,
      role: "arbitrator",
    }),
    (tx: DrizzleDb) => tx.insert(projects).values({
      id: DEMO_PROJECT_ID,
      tenantId: DEMO_TENANT_ID,
      name: "电商搜索相关性测评（演示）",
    }),
    ...DEMO_QUERIES.map((q, i) =>
      (tx: DrizzleDb) => tx.insert(queries).values({
        id: `demo-q-${i + 1}`,
        projectId: DEMO_PROJECT_ID,
        text: q.text,
        category: q.category,
        queryType: q.queryType,
        frequency: q.frequency,
        hash: queryHash(q.text),
      }),
    ),
    // The demo rater and the fake raters are all qualified, so the rating
    // desk is immediately usable.
    ...[DEMO_RATER_USER_ID, ...DEMO_RATER_IDS].map((userId, i) =>
      (tx: DrizzleDb) => tx.insert(raterQualifications).values({
        id: `demo-rq-${i + 1}`,
        projectId: DEMO_PROJECT_ID,
        userId,
        status: "qualified",
        examScore: 0.9,
      }),
    ),
  ]);

  // Demo search sources: display fixtures pointing at mock endpoints so the
  // sources page and the round-creation wizard have realistic entries. auth
  // type 'none' stores no secret, so seeding needs no CREDENTIAL_KEY.
  const presetByType = new Map(SEARCH_SOURCE_PRESETS.map((p) => [p.type, p]));
  const searchSourceRows = (
    [
      { id: "demo-ss-es", name: "演示 ES 集群", type: "elasticsearch", endpoint: "https://es-mock.queryjudge.dev" },
      { id: "demo-ss-rest", name: "演示通用 REST 源", type: "generic", endpoint: "https://search-mock.queryjudge.dev/api/search" },
    ] as const
  ).map((s) => {
    const preset = presetByType.get(s.type)!;
    return {
      id: s.id,
      projectId: DEMO_PROJECT_ID,
      name: s.name,
      type: s.type,
      endpoint: s.endpoint,
      authConfig: JSON.stringify({ type: "none", name: "", value: "" }),
      requestTpl: JSON.stringify(preset.request_tpl),
      responseMap: JSON.stringify(preset.response_map),
    };
  });

  // Demo query sets: drawn with the real sampling core so stratum and
  // inclusion_prob are honest, and the stored spec mirrors the API's shape
  // (request spec + server stamps + effective boundaries). Fixed seeds keep
  // the daily reseed's draws stable.
  const library: LibraryQuery[] = DEMO_QUERIES.map((q, i) => ({
    id: `demo-q-${i + 1}`,
    frequency: q.frequency,
    category: q.category,
    queryType: q.queryType,
  }));
  const demoSetSpecs: { id: string; name: string; description: string; spec: SamplingSpec }[] = [
    {
      id: DEMO_QUERY_SET_BENCHMARK_ID,
      name: "核心基准集（分层）",
      description: "头/腰/尾分层配额抽样，用于跨轮次的版本对比",
      spec: {
        method: "stratified",
        seed: 20261101,
        strata: { mode: "auto_quantile", quota: { head: 3, mid: 4, tail: 6 } },
      },
    },
    {
      id: "demo-qs-traffic",
      name: "流量样本（PPS）",
      description: "按频次成比例抽样，近似流量加权视角",
      spec: { method: "pps", size: 8, seed: 20261201 },
    },
  ];
  const demoSetRows: {
    set: typeof querySets.$inferInsert;
    members: (typeof querySetMembers.$inferInsert)[];
  }[] = [];
  for (const s of demoSetSpecs) {
    const result = drawSample(s.spec, library);
    const storedSpec: Record<string, unknown> = {
      ...s.spec,
      library_size: library.length,
      drawn_at: new Date().toISOString(),
    };
    if (s.spec.method === "stratified" && result.stats.boundaries) {
      storedSpec.strata = {
        ...s.spec.strata,
        boundaries: result.stats.boundaries.map((b) => ({ key: b.key, min_freq: b.minFreq })),
      };
    }
    demoSetRows.push({
      set: {
        id: s.id,
        projectId: DEMO_PROJECT_ID,
        name: s.name,
        description: s.description,
        method: s.spec.method,
        spec: JSON.stringify(storedSpec),
        createdBy: DEMO_ADMIN_USER_ID,
      },
      members: result.members.map((m) => ({
        querySetId: s.id,
        queryId: m.queryId,
        stratum: m.stratum,
        inclusionProb: m.inclusionProb,
        source: "sampled",
      })),
    });
  }
  await batchInChunks(db, () => [
    ...searchSourceRows.map((row) => (tx: DrizzleDb) => tx.insert(searchSources).values(row)),
    ...demoSetRows.flatMap(({ set, members }) => [
      (tx: DrizzleDb) => tx.insert(querySets).values(set),
      ...members.map((row) => (tx: DrizzleDb) => tx.insert(querySetMembers).values(row)),
    ]),
  ]);

  // Close public registration (kept across wipes; inserted only if missing).
  const setup = await db.select({ id: setupState.id }).from(setupState).limit(1);
  if (setup.length === 0) {
    await db.insert(setupState).values({ id: "bootstrap" });
  }
}
