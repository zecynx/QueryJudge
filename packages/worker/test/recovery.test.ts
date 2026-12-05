/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, desc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  ASSIGNMENT_TTL_HOURS,
  runHourlyRecovery,
} from "@queryjudge/core/judging/recovery";
import worker from "../src/index";
import {
  assignments,
  auditLogs,
  evalRounds,
  goldenTasks,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { makeQualifiedRater } from "./helpers";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";
/** Fixed clock for the pure recovery function: every relative timestamp in
 * this file derives from NOW so runs are deterministic. */
const NOW = new Date("2026-11-30T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

let db: DrizzleDb;
let tenantId = "";

async function makeProject(): Promise<string> {
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({
    id: projectId,
    tenantId,
    name: "recovery",
    // Golden mixing must never intercept the dispatch assertions below.
    qcConfig: JSON.stringify({ goldenMixRatio: 0 }),
  });
  return projectId;
}

/** One query + one rating round + one snapshot + one pair. */
async function makePair(
  projectId: string,
  opts: { humanVotesRequired?: number } = {},
): Promise<{ pairId: string; roundId: string; queryId: string }> {
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "coffee maker",
    hash: crypto.randomUUID(),
  });
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId,
    projectId,
    name: "round",
    status: "rating",
  });
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId: "p1",
    title: "Product p1",
    fingerprint: "fp-p1",
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId: "p1",
    snapshotId,
    rank: 1,
    status: "pending",
    humanVotesRequired: opts.humanVotesRequired ?? 2,
  });
  return { pairId, roundId, queryId };
}

async function addAssignment(opts: {
  userId: string;
  kind: "initial" | "resample" | "exam" | "golden";
  status: "assigned" | "submitted" | "expired";
  pairId?: string | null;
  goldenTaskId?: string | null;
  assignedAt: Date;
  submittedAt?: Date | null;
}): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(assignments).values({
    id,
    pairId: opts.pairId ?? null,
    userId: opts.userId,
    kind: opts.kind,
    seq: 1,
    status: opts.status,
    goldenTaskId: opts.goldenTaskId ?? null,
    assignedAt: opts.assignedAt,
    submittedAt: opts.submittedAt ?? null,
  });
  return id;
}

async function assignmentRow(id: string) {
  const rows = await db
    .select()
    .from(assignments)
    .where(eq(assignments.id, id))
    .limit(1);
  return rows[0];
}

async function auditRows(action: string, projectId: string) {
  return db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.projectId, projectId)))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id));
}

function fetchNext(cookie: string, projectId: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${projectId}/tasks/next`, {
    headers: { cookie },
  });
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as unknown as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Recovery Tenant" });
});

describe("runHourlyRecovery — assignment expiry", () => {
  it("expires stale initial assignments and releases the pair quota", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId, { humanVotesRequired: 1 });
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `holder-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const other = await makeQualifiedRater(db, env.SESSIONS, {
      email: `other-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "assigned",
      pairId,
      assignedAt: new Date(NOW.getTime() - 25 * HOUR),
    });

    // While the stale assignment counts, the pair is full for everyone else.
    const before = await fetchNext(other.cookie, projectId);
    expect(before.status).toBe(200);
    expect(((await before.json()) as { task: unknown }).task).toBeNull();

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 1, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentId)).status).toBe("expired");

    const logs = await auditRows("cron.assignment_expire", projectId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      tenantId,
      projectId,
      userId: null,
      entity: "assignment",
      entityId: null,
    });
    expect(JSON.parse(logs[0].detail ?? "{}")).toEqual({ count: 1 });

    // The expired assignment no longer fills the pair: another rater claims it.
    const after = await fetchNext(other.cookie, projectId);
    expect(after.status).toBe(200);
    const body = (await after.json()) as { task: { pair: { id: string } } | null };
    expect(body.task?.pair.id).toBe(pairId);
  });

  it("expires stale resample assignments", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `resample-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "resample",
      status: "assigned",
      pairId,
      assignedAt: new Date(NOW.getTime() - ASSIGNMENT_TTL_HOURS * HOUR - MINUTE),
    });

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 1, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentId)).status).toBe("expired");
  });

  it("expires more than 100 stale assignments in one project", async () => {
    const projectId = await makeProject();
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `bulk-expiry-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentIds: string[] = [];
    for (let i = 0; i < 105; i += 1) {
      const { pairId } = await makePair(projectId);
      assignmentIds.push(
        await addAssignment({
          userId: holder.userId,
          kind: "initial",
          status: "assigned",
          pairId,
          assignedAt: new Date(NOW.getTime() - 25 * HOUR),
        }),
      );
    }

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 105, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentIds[0])).status).toBe("expired");
    expect((await assignmentRow(assignmentIds[90])).status).toBe("expired");
    expect((await assignmentRow(assignmentIds[104])).status).toBe("expired");

    const logs = await auditRows("cron.assignment_expire", projectId);
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0].detail ?? "{}")).toEqual({ count: 105 });
  });

  it("leaves fresh assignments untouched and writes no audit", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `fresh-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "assigned",
      pairId,
      assignedAt: new Date(NOW.getTime() - HOUR),
    });

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 0, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentId)).status).toBe("assigned");
    expect(await auditRows("cron.assignment_expire", projectId)).toHaveLength(0);
  });

  it("never expires golden or exam assignments", async () => {
    const projectId = await makeProject();
    const { queryId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `golden-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const goldenTaskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId,
      queryId,
      productId: "g1",
      grade: 3,
      rationale: "gold",
    });
    const stale = new Date(NOW.getTime() - 48 * HOUR);
    const goldenId = await addAssignment({
      userId: holder.userId,
      kind: "golden",
      status: "assigned",
      goldenTaskId,
      assignedAt: stale,
    });
    const examId = await addAssignment({
      userId: holder.userId,
      kind: "exam",
      status: "assigned",
      goldenTaskId,
      assignedAt: stale,
    });

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 0, unwedgedPairs: 0 });
    expect((await assignmentRow(goldenId)).status).toBe("assigned");
    expect((await assignmentRow(examId)).status).toBe("assigned");
  });
});

describe("runHourlyRecovery — wedged pair recovery", () => {
  it("unwedges a submitted pair assignment that has no judgment", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `wedged-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "submitted",
      pairId,
      assignedAt: new Date(NOW.getTime() - 2 * HOUR),
      submittedAt: new Date(NOW.getTime() - 10 * MINUTE),
    });

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 0, unwedgedPairs: 1 });

    const row = await assignmentRow(assignmentId);
    expect(row.status).toBe("assigned");
    expect(row.submittedAt).toBeNull();

    const logs = await auditRows("cron.pair_unwedge", projectId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      tenantId,
      projectId,
      userId: null,
      entity: "assignment",
      entityId: null,
    });
    expect(JSON.parse(logs[0].detail ?? "{}")).toEqual({ count: 1 });
  });

  it("unwedges more than 100 submitted assignments in one project", async () => {
    const projectId = await makeProject();
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `bulk-unwedge-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentIds: string[] = [];
    for (let i = 0; i < 105; i += 1) {
      const { pairId } = await makePair(projectId);
      assignmentIds.push(
        await addAssignment({
          userId: holder.userId,
          kind: "initial",
          status: "submitted",
          pairId,
          assignedAt: new Date(NOW.getTime() - 2 * HOUR),
          submittedAt: new Date(NOW.getTime() - 10 * MINUTE),
        }),
      );
    }

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 0, unwedgedPairs: 105 });
    for (const index of [0, 90, 104]) {
      const row = await assignmentRow(assignmentIds[index]);
      expect(row.status).toBe("assigned");
      expect(row.submittedAt).toBeNull();
    }

    const logs = await auditRows("cron.pair_unwedge", projectId);
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0].detail ?? "{}")).toEqual({ count: 105 });
  });

  it("lets the rater resubmit a wedged assignment and never re-flags it", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `resubmit-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "submitted",
      pairId,
      assignedAt: new Date(NOW.getTime() - 2 * HOUR),
      submittedAt: new Date(NOW.getTime() - 10 * MINUTE),
    });

    await runHourlyRecovery(db, NOW);
    expect((await assignmentRow(assignmentId)).status).toBe("assigned");

    const submit = await SELF.fetch(`${BASE}/api/tasks/${assignmentId}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: holder.cookie },
      body: JSON.stringify({ grade: 3 }),
    });
    expect(submit.status).toBe(200);
    expect(((await submit.json()) as { result: string }).result).toBe("recorded");

    // The resubmission wrote a judgment: the next sweep must not touch it.
    const again = await runHourlyRecovery(db, NOW);
    expect(again).toEqual({ expiredAssignments: 0, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentId)).status).toBe("submitted");
  });

  it("leaves recently submitted assignments within the grace window", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `inflight-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "submitted",
      pairId,
      assignedAt: new Date(NOW.getTime() - HOUR),
      submittedAt: new Date(NOW.getTime() - 2 * MINUTE),
    });

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 0, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentId)).status).toBe("submitted");
    expect(await auditRows("cron.pair_unwedge", projectId)).toHaveLength(0);
  });

  it("leaves submitted assignments that have a judgment", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `judged-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "submitted",
      pairId,
      assignedAt: new Date(NOW.getTime() - 2 * HOUR),
      submittedAt: new Date(NOW.getTime() - 10 * MINUTE),
    });
    await db.insert(judgments).values({
      id: crypto.randomUUID(),
      pairId,
      assignmentId,
      source: "human",
      grade: 3,
      judgeId: holder.userId,
    });

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 0, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentId)).status).toBe("submitted");
    expect(await auditRows("cron.pair_unwedge", projectId)).toHaveLength(0);
  });

  it("does not unwedge golden assignments (they answer into golden_results)", async () => {
    const projectId = await makeProject();
    const { queryId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `goldenwedge-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    const goldenTaskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId,
      queryId,
      productId: "g1",
      grade: 3,
      rationale: "gold",
    });
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "golden",
      status: "submitted",
      goldenTaskId,
      assignedAt: new Date(NOW.getTime() - 2 * HOUR),
      submittedAt: new Date(NOW.getTime() - 10 * MINUTE),
    });

    const result = await runHourlyRecovery(db, NOW);
    expect(result).toEqual({ expiredAssignments: 0, unwedgedPairs: 0 });
    expect((await assignmentRow(assignmentId)).status).toBe("submitted");
  });

  it("is idempotent: a second run recovers nothing and writes no audit", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const { pairId: pairId2 } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `idem-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "assigned",
      pairId,
      assignedAt: new Date(NOW.getTime() - 30 * HOUR),
    });
    await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "submitted",
      pairId: pairId2,
      assignedAt: new Date(NOW.getTime() - 2 * HOUR),
      submittedAt: new Date(NOW.getTime() - 10 * MINUTE),
    });

    const first = await runHourlyRecovery(db, NOW);
    expect(first).toEqual({ expiredAssignments: 1, unwedgedPairs: 1 });
    const expireLogs = (await auditRows("cron.assignment_expire", projectId)).length;
    const unwedgeLogs = (await auditRows("cron.pair_unwedge", projectId)).length;

    const second = await runHourlyRecovery(db, NOW);
    expect(second).toEqual({ expiredAssignments: 0, unwedgedPairs: 0 });
    expect(await auditRows("cron.assignment_expire", projectId)).toHaveLength(expireLogs);
    expect(await auditRows("cron.pair_unwedge", projectId)).toHaveLength(unwedgeLogs);
  });
});

describe("scheduled handler", () => {
  it("runs the hourly recovery through ctx.waitUntil", async () => {
    const projectId = await makeProject();
    const { pairId } = await makePair(projectId);
    const holder = await makeQualifiedRater(db, env.SESSIONS, {
      email: `cron-${crypto.randomUUID()}@example.com`,
      tenantId,
      projectId,
    });
    // The handler uses the real clock, so this row derives from Date.now().
    const assignmentId = await addAssignment({
      userId: holder.userId,
      kind: "initial",
      status: "assigned",
      pairId,
      assignedAt: new Date(Date.now() - 25 * HOUR),
    });

    expect(typeof worker.scheduled).toBe("function");
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise);
      },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const event = {
      cron: "7 * * * *",
      scheduledTime: Date.now(),
      noRetry: () => {},
    } as unknown as ScheduledEvent;

    await worker.scheduled(event, env as unknown as Env, ctx);
    expect(pending).toHaveLength(1);
    await pending[0];

    expect((await assignmentRow(assignmentId)).status).toBe("expired");
    expect(await auditRows("cron.assignment_expire", projectId)).toHaveLength(1);
  });
});
