import { eq, inArray, or } from "drizzle-orm";
import { hashPassword } from "../auth/crypto";
import type { DrizzleDb } from "../db/client";
import {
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
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_USER_ID,
  DEMO_ARBITRATOR_ID,
  DEMO_PASSWORD,
  DEMO_PROJECT_ID,
  DEMO_RATER_EMAIL,
  DEMO_RATER_IDS,
  DEMO_RATER_USER_ID,
  DEMO_TENANT_ID,
} from "./constants";
import { DEMO_QUERIES } from "./fixtures";

/** D1 batch statements are chunked to stay well under statement limits. */
const BATCH_SIZE = 50;

export async function batchInChunks(db: DrizzleDb, statements: unknown[]): Promise<void> {
  for (let i = 0; i < statements.length; i += BATCH_SIZE) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await db.batch(statements.slice(i, i + BATCH_SIZE) as any);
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
  const projectIds = db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.tenantId, DEMO_TENANT_ID));
  const roundIds = db
    .select({ id: evalRounds.id })
    .from(evalRounds)
    .where(inArray(evalRounds.projectId, projectIds));
  const pairIds = db.select({ id: pairs.id }).from(pairs).where(inArray(pairs.roundId, roundIds));
  const setIds = db
    .select({ id: querySets.id })
    .from(querySets)
    .where(inArray(querySets.projectId, projectIds));
  const goldenTaskIds = db
    .select({ id: goldenTasks.id })
    .from(goldenTasks)
    .where(inArray(goldenTasks.projectId, projectIds));
  const runIds = db
    .select({ id: llmCalibrationRuns.id })
    .from(llmCalibrationRuns)
    .where(inArray(llmCalibrationRuns.projectId, projectIds));
  const userIds = db.select({ id: users.id }).from(users).where(eq(users.tenantId, DEMO_TENANT_ID));

  await db.batch([
    db.delete(resampleRecords).where(inArray(resampleRecords.roundId, roundIds)),
    db.delete(llmCalibrationItems).where(inArray(llmCalibrationItems.runId, runIds)),
    db.delete(llmCalibrationRuns).where(inArray(llmCalibrationRuns.projectId, projectIds)),
    db.delete(llmJobs).where(inArray(llmJobs.roundId, roundIds)),
    db.delete(fetchJobs).where(inArray(fetchJobs.roundId, roundIds)),
    db.delete(goldenResults).where(inArray(goldenResults.goldenTaskId, goldenTaskIds)),
    db.delete(judgments).where(inArray(judgments.pairId, pairIds)),
    db.delete(arbitrations).where(inArray(arbitrations.pairId, pairIds)),
    // assignments.golden_task_id references golden_tasks, so assignments go
    // first — a visitor's golden rating session otherwise wedges the wipe
    // (and the daily reseed with it) on the FK.
    db
      .delete(assignments)
      .where(
        or(
          inArray(assignments.pairId, pairIds),
          inArray(assignments.goldenTaskId, goldenTaskIds),
          inArray(assignments.userId, userIds),
        ),
      ),
    db.delete(goldenTasks).where(inArray(goldenTasks.projectId, projectIds)),
    db.delete(pairs).where(inArray(pairs.roundId, roundIds)),
    db.delete(productSnapshots).where(inArray(productSnapshots.projectId, projectIds)),
    db.delete(evalRounds).where(inArray(evalRounds.projectId, projectIds)),
    // eval_rounds.query_set_id references query_sets, so the rounds delete
    // must land first; query_set_members references both query_sets and
    // queries, so members go before their set and before the queries
    // delete. A visitor-drawn set otherwise wedges the reseed on the FK.
    db.delete(querySetMembers).where(inArray(querySetMembers.querySetId, setIds)),
    db.delete(querySets).where(inArray(querySets.projectId, projectIds)),
    db.delete(goldLabels).where(inArray(goldLabels.projectId, projectIds)),
    db.delete(queries).where(inArray(queries.projectId, projectIds)),
    db.delete(searchSources).where(inArray(searchSources.projectId, projectIds)),
    db.delete(llmConfigs).where(inArray(llmConfigs.projectId, projectIds)),
    db.delete(raterQualifications).where(inArray(raterQualifications.projectId, projectIds)),
    db.delete(auditLogs).where(eq(auditLogs.tenantId, DEMO_TENANT_ID)),
    db.delete(memberships).where(eq(memberships.tenantId, DEMO_TENANT_ID)),
    db.delete(users).where(eq(users.tenantId, DEMO_TENANT_ID)),
    db.delete(projects).where(eq(projects.tenantId, DEMO_TENANT_ID)),
    db.delete(tenants).where(eq(tenants.id, DEMO_TENANT_ID)),
  ]);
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
export async function seedDemoBase(db: DrizzleDb): Promise<void> {
  await wipeDemoTenant(db);

  const passwordHash = await hashPassword(DEMO_PASSWORD);

  const statements = [
    db.insert(tenants).values({ id: DEMO_TENANT_ID, name: "演示租户" }),
    db.insert(users).values({
      id: DEMO_RATER_USER_ID,
      tenantId: DEMO_TENANT_ID,
      email: DEMO_RATER_EMAIL,
      name: "演示标注员",
      passwordHash,
    }),
    db.insert(users).values({
      id: DEMO_ADMIN_USER_ID,
      tenantId: DEMO_TENANT_ID,
      email: DEMO_ADMIN_EMAIL,
      name: "演示管理员",
      passwordHash,
    }),
    ...DEMO_RATER_IDS.map((id, i) =>
      db.insert(users).values({
        id,
        tenantId: DEMO_TENANT_ID,
        email: `rater${i + 1}@queryjudge.dev`,
        name: RATER_NAMES[i],
        passwordHash: NO_LOGIN_HASH,
      }),
    ),
    db.insert(users).values({
      id: DEMO_ARBITRATOR_ID,
      tenantId: DEMO_TENANT_ID,
      email: "arbitrator@queryjudge.dev",
      name: ARBITRATOR_NAME,
      passwordHash: NO_LOGIN_HASH,
    }),
    // Demo accounts: the rater rates; the admin runs the full evaluation
    // workflow (rounds, arbitration, configs) without member management.
    db.insert(memberships).values({
      id: "demo-m-rater-login",
      userId: DEMO_RATER_USER_ID,
      tenantId: DEMO_TENANT_ID,
      role: "rater",
    }),
    db.insert(memberships).values({
      id: "demo-m-pm",
      userId: DEMO_ADMIN_USER_ID,
      tenantId: DEMO_TENANT_ID,
      role: "project_manager",
    }),
    db.insert(memberships).values({
      id: "demo-m-arbitrator",
      userId: DEMO_ADMIN_USER_ID,
      tenantId: DEMO_TENANT_ID,
      role: "arbitrator",
    }),
    ...DEMO_RATER_IDS.map((id, i) =>
      db.insert(memberships).values({
        id: `demo-m-rater-${i + 1}`,
        userId: id,
        tenantId: DEMO_TENANT_ID,
        role: "rater",
      }),
    ),
    db.insert(memberships).values({
      id: "demo-m-arbitrator-1",
      userId: DEMO_ARBITRATOR_ID,
      tenantId: DEMO_TENANT_ID,
      role: "arbitrator",
    }),
    db.insert(projects).values({
      id: DEMO_PROJECT_ID,
      tenantId: DEMO_TENANT_ID,
      name: "电商搜索相关性测评（演示）",
    }),
    ...DEMO_QUERIES.map((q, i) =>
      db.insert(queries).values({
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
      db.insert(raterQualifications).values({
        id: `demo-rq-${i + 1}`,
        projectId: DEMO_PROJECT_ID,
        userId,
        status: "qualified",
        examScore: 0.9,
      }),
    ),
  ];

  await batchInChunks(db, statements);

  // Close public registration (kept across wipes; inserted only if missing).
  const setup = await db.select({ id: setupState.id }).from(setupState).limit(1);
  if (setup.length === 0) {
    await db.insert(setupState).values({ id: "bootstrap" });
  }
}
