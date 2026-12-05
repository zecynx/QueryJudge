/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  assignments,
  evalRounds,
  goldLabels,
  goldenResults,
  goldenTasks,
  judgments,
  pairs,
  productSnapshots,
  projects,
  queries,
  raterQualifications,
  tenants,
  users,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import {
  DEFAULT_BREAKER,
  DEFAULT_GOLDEN_MIX_RATIO,
  checkBreaker,
  parseQcConfig,
  type BreakerConfig,
} from "@queryjudge/core/judging/breaker";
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

let db: DrizzleDb;
let tenantId = "";

const UNIT_BREAKER: BreakerConfig = {
  consecutiveWrong: 2,
  windowSize: 5,
  minAccuracy: 0.6,
  action: "alert",
};

async function makeProject(
  name: string,
  qcConfig: Record<string, unknown> = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(projects).values({
    id,
    tenantId,
    name,
    qcConfig: JSON.stringify(qcConfig),
  });
  await db.insert(queries).values({
    id: crypto.randomUUID(),
    projectId: id,
    text: `query-${name}`,
    hash: `hash-${id}`,
  });
  return id;
}

async function makeBareUser(email: string): Promise<string> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email,
    name: email,
    passwordHash: "unused",
  });
  return userId;
}

async function makeGoldenTask(
  forProject: string,
  productId: string,
  grade: number,
): Promise<string> {
  const queryRows = await db
    .select({ id: queries.id })
    .from(queries)
    .where(eq(queries.projectId, forProject))
    .limit(1);
  const id = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id,
    projectId: forProject,
    queryId: queryRows[0].id,
    productId,
    grade,
    rationale: `rationale-${id}`,
  });
  return id;
}

async function makeGoldenAssignment(
  goldenTaskId: string,
  userId: string,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(assignments).values({
    id,
    pairId: null,
    userId,
    kind: "golden",
    seq: 1,
    goldenTaskId,
  });
  return id;
}

async function insertResult(
  goldenTaskId: string,
  userId: string,
  correct: 0 | 1,
  createdAt: Date,
  context: "exam" | "in_task" = "in_task",
): Promise<void> {
  await db.insert(goldenResults).values({
    id: crypto.randomUUID(),
    goldenTaskId,
    userId,
    grade: 2,
    correct,
    context,
    createdAt,
  });
}

function submit(
  cookie: string,
  assignmentId: string,
  body: unknown,
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/tasks/${assignmentId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

async function qualificationOf(projectId: string, userId: string) {
  const rows = await db
    .select()
    .from(raterQualifications)
    .where(
      and(
        eq(raterQualifications.projectId, projectId),
        eq(raterQualifications.userId, userId),
      ),
    );
  return rows[0];
}

/** Sequential timestamps so "latest N" ordering is deterministic. */
let tick = 1_700_000_000_000;
function nextInstant(): Date {
  tick += 60_000;
  return new Date(tick);
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Breaker Tenant" });
});

describe("parseQcConfig", () => {
  it("returns plan defaults for empty or malformed config", () => {
    for (const raw of ["{}", "not json", "null", "42"]) {
      const parsed = parseQcConfig(raw);
      expect(parsed.goldenMixRatio).toBe(DEFAULT_GOLDEN_MIX_RATIO);
      expect(parsed.breaker).toEqual(DEFAULT_BREAKER);
    }
  });

  it("reads goldenMixRatio and breaker overrides", () => {
    const parsed = parseQcConfig(
      JSON.stringify({
        goldenMixRatio: 1,
        breaker: {
          consecutiveWrong: 3,
          windowSize: 10,
          minAccuracy: 0.5,
          action: "suspend",
        },
      }),
    );
    expect(parsed.goldenMixRatio).toBe(1);
    expect(parsed.breaker).toEqual({
      consecutiveWrong: 3,
      windowSize: 10,
      minAccuracy: 0.5,
      action: "suspend",
    });
  });

  it("ignores out-of-range or wrongly-typed values per field", () => {
    const parsed = parseQcConfig(
      JSON.stringify({
        goldenMixRatio: 2,
        breaker: {
          consecutiveWrong: 0,
          windowSize: 2.5,
          minAccuracy: -1,
          action: "nuke",
        },
      }),
    );
    expect(parsed.goldenMixRatio).toBe(DEFAULT_GOLDEN_MIX_RATIO);
    expect(parsed.breaker).toEqual(DEFAULT_BREAKER);
  });
});

describe("parseQcConfig — llmBreaker", () => {
  it("defaults to a 50-vote window, 0.3 overturn rate, and alert", () => {
    for (const raw of ["{}", "not json", "null", "42"]) {
      expect(parseQcConfig(raw).llmBreaker).toEqual({
        windowSize: 50,
        maxOverturnRate: 0.3,
        action: "alert",
      });
    }
  });

  it("accepts partial overrides without resetting the other fields", () => {
    const parsed = parseQcConfig(
      JSON.stringify({ llmBreaker: { windowSize: 10, action: "suspend" } }),
    );
    expect(parsed.llmBreaker).toEqual({
      windowSize: 10,
      maxOverturnRate: 0.3,
      action: "suspend",
    });
  });

  it("falls back per field for out-of-range or wrongly-typed values", () => {
    const parsed = parseQcConfig(
      JSON.stringify({
        llmBreaker: { windowSize: 0, maxOverturnRate: 0.8, action: "disable" },
      }),
    );
    expect(parsed.llmBreaker).toEqual({
      windowSize: 50,
      maxOverturnRate: 0.8,
      action: "alert",
    });
    expect(
      parseQcConfig(
        JSON.stringify({ llmBreaker: { windowSize: 2.5, maxOverturnRate: 1.1 } }),
      ).llmBreaker,
    ).toEqual({ windowSize: 50, maxOverturnRate: 0.3, action: "alert" });
  });
});

describe("checkBreaker", () => {
  it("triggers 'consecutive' when the latest consecutiveWrong in_task results are all wrong", async () => {
    const projectId = await makeProject("unit-consecutive");
    const taskId = await makeGoldenTask(projectId, "uc1", 3);
    const userId = await makeBareUser("uc@example.com");
    await insertResult(taskId, userId, 1, nextInstant());
    await insertResult(taskId, userId, 0, nextInstant());
    await insertResult(taskId, userId, 0, nextInstant());

    const verdict = await checkBreaker(db, projectId, userId, UNIT_BREAKER);
    expect(verdict).toEqual({ triggered: true, reason: "consecutive" });
  });

  it("does not trigger with fewer results than consecutiveWrong", async () => {
    const projectId = await makeProject("unit-too-few");
    const taskId = await makeGoldenTask(projectId, "uf1", 3);
    const userId = await makeBareUser("uf@example.com");
    await insertResult(taskId, userId, 0, nextInstant());

    const verdict = await checkBreaker(db, projectId, userId, UNIT_BREAKER);
    expect(verdict).toEqual({ triggered: false });
  });

  it("does not trigger 'consecutive' when the latest run is broken by a correct answer", async () => {
    const projectId = await makeProject("unit-broken-run");
    const taskId = await makeGoldenTask(projectId, "ub1", 3);
    const userId = await makeBareUser("ub@example.com");
    await insertResult(taskId, userId, 0, nextInstant());
    await insertResult(taskId, userId, 1, nextInstant());

    const verdict = await checkBreaker(db, projectId, userId, UNIT_BREAKER);
    expect(verdict).toEqual({ triggered: false });
  });

  it("triggers 'window' when accuracy in the latest windowSize results is below minAccuracy", async () => {
    const projectId = await makeProject("unit-window");
    const taskId = await makeGoldenTask(projectId, "uw1", 3);
    const userId = await makeBareUser("uw@example.com");
    // Oldest → newest: 2 correct out of 5 (0.4 < 0.6); the latest two are
    // not both wrong, so only the window rule can fire.
    await insertResult(taskId, userId, 0, nextInstant());
    await insertResult(taskId, userId, 1, nextInstant());
    await insertResult(taskId, userId, 0, nextInstant());
    await insertResult(taskId, userId, 1, nextInstant());
    await insertResult(taskId, userId, 0, nextInstant());

    const verdict = await checkBreaker(db, projectId, userId, UNIT_BREAKER);
    expect(verdict).toEqual({ triggered: true, reason: "window" });
  });

  it("does not trigger 'window' at exactly minAccuracy", async () => {
    const projectId = await makeProject("unit-window-boundary");
    const taskId = await makeGoldenTask(projectId, "uwb1", 3);
    const userId = await makeBareUser("uwb@example.com");
    // 3 correct out of 5 = 0.6, not below minAccuracy 0.6.
    await insertResult(taskId, userId, 0, nextInstant());
    await insertResult(taskId, userId, 1, nextInstant());
    await insertResult(taskId, userId, 0, nextInstant());
    await insertResult(taskId, userId, 1, nextInstant());
    await insertResult(taskId, userId, 1, nextInstant());

    const verdict = await checkBreaker(db, projectId, userId, UNIT_BREAKER);
    expect(verdict).toEqual({ triggered: false });
  });

  it("skips the window rule with fewer than windowSize results", async () => {
    const projectId = await makeProject("unit-window-skip");
    const taskId = await makeGoldenTask(projectId, "uws1", 3);
    const userId = await makeBareUser("uws@example.com");
    // Four wrong answers: consecutiveWrong=10 out of reach, windowSize=5
    // not met either.
    for (let i = 0; i < 4; i++) {
      await insertResult(taskId, userId, 0, nextInstant());
    }

    const verdict = await checkBreaker(db, projectId, userId, {
      ...UNIT_BREAKER,
      consecutiveWrong: 10,
    });
    expect(verdict).toEqual({ triggered: false });
  });

  it("scopes results to the project and to context='in_task'", async () => {
    const projectA = await makeProject("unit-scope-a");
    const projectB = await makeProject("unit-scope-b");
    const taskA = await makeGoldenTask(projectA, "usa1", 3);
    const taskB = await makeGoldenTask(projectB, "usb1", 3);
    const userId = await makeBareUser("us@example.com");
    // Two wrong in another project, two wrong exam answers in this project:
    // neither counts for project A's in_task breaker.
    await insertResult(taskB, userId, 0, nextInstant());
    await insertResult(taskB, userId, 0, nextInstant());
    await insertResult(taskA, userId, 0, nextInstant(), "exam");
    await insertResult(taskA, userId, 0, nextInstant(), "exam");

    const verdict = await checkBreaker(db, projectA, userId, UNIT_BREAKER);
    expect(verdict).toEqual({ triggered: false });
  });

  it("reports 'consecutive' when both rules would fire", async () => {
    const projectId = await makeProject("unit-precedence");
    const taskId = await makeGoldenTask(projectId, "up1", 3);
    const userId = await makeBareUser("up@example.com");
    for (let i = 0; i < 5; i++) {
      await insertResult(taskId, userId, 0, nextInstant());
    }

    const verdict = await checkBreaker(db, projectId, userId, UNIT_BREAKER);
    expect(verdict).toEqual({ triggered: true, reason: "consecutive" });
  });
});

describe("golden in-task submission", () => {
  it("records golden_results, bumps use_count, and leaves pairs/judgments/labels untouched", async () => {
    const projectId = await makeProject("golden-submit", {
      breaker: { consecutiveWrong: 5, windowSize: 20, minAccuracy: 0.7, action: "alert" },
    });
    // A pending pair that must stay exactly as it is.
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "side-effect-round",
      status: "rating",
    });
    const queryRows = await db
      .select({ id: queries.id })
      .from(queries)
      .where(eq(queries.projectId, projectId))
      .limit(1);
    const snapshotId = crypto.randomUUID();
    await db.insert(productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: "se1",
      title: "Side Effect Product",
      fingerprint: "fp-se1",
      roundId,
    });
    const pairId = crypto.randomUUID();
    await db.insert(pairs).values({
      id: pairId,
      roundId,
      queryId: queryRows[0].id,
      productId: "se1",
      snapshotId,
      rank: 1,
      status: "pending",
    });

    const goldenId = await makeGoldenTask(projectId, "seg1", 3);
    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "se@example.com",
      tenantId,
      projectId,
    });
    const assignmentId = await makeGoldenAssignment(goldenId, rater.userId);

    const res = await submit(rater.cookie, assignmentId, { grade: 3 });
    expect(res.status).toBe(200);
    // The exact-shape assertion also guards against leaking correctness.
    expect(await res.json()).toEqual({ result: "recorded" });

    const results = await db
      .select()
      .from(goldenResults)
      .where(eq(goldenResults.assignmentId, assignmentId));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      goldenTaskId: goldenId,
      userId: rater.userId,
      grade: 3,
      correct: 1,
      context: "in_task",
    });

    const taskRows = await db
      .select()
      .from(goldenTasks)
      .where(eq(goldenTasks.id, goldenId));
    expect(taskRows[0].useCount).toBe(1);

    const assignmentRows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, assignmentId));
    expect(assignmentRows[0].status).toBe("submitted");
    expect(assignmentRows[0].submittedAt).not.toBeNull();

    // Review Focus 2: no judgment, no pair movement, no gold label.
    expect(
      await db.select().from(judgments).where(eq(judgments.pairId, pairId)),
    ).toHaveLength(0);
    const pairRows = await db.select().from(pairs).where(eq(pairs.id, pairId));
    expect(pairRows[0].status).toBe("pending");
    expect(
      await db.select().from(goldLabels).where(eq(goldLabels.projectId, projectId)),
    ).toHaveLength(0);
  });

  it("enforces the same validation contract as pair tasks (blind parity)", async () => {
    const projectId = await makeProject("golden-validation");
    const goldenId = await makeGoldenTask(projectId, "gv1", 3);
    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "gv@example.com",
      tenantId,
      projectId,
    });
    const other = await makeQualifiedRater(db, env.SESSIONS, {
      email: "gv-other@example.com",
      tenantId,
      projectId,
    });
    const assignmentId = await makeGoldenAssignment(goldenId, rater.userId);

    const invalid = await submit(rater.cookie, assignmentId, { grade: 99 });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_grade" });

    // Low grades need a reason, exactly like pair tasks.
    const noReason = await submit(rater.cookie, assignmentId, { grade: 1 });
    expect(noReason.status).toBe(400);
    expect(await noReason.json()).toEqual({ error: "reason_required" });

    // Another user's golden assignment is the same 404 as a missing one.
    const notMine = await submit(other.cookie, assignmentId, { grade: 3 });
    expect(notMine.status).toBe(404);
    expect(await notMine.json()).toEqual({ error: "not_found" });

    const unknown = await submit(rater.cookie, crypto.randomUUID(), { grade: 3 });
    expect(unknown.status).toBe(404);

    const ok = await submit(rater.cookie, assignmentId, { grade: 1, reason: "off-topic" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ result: "recorded" });

    // Wrong answer (golden grade is 3): recorded with correct=0.
    const results = await db
      .select()
      .from(goldenResults)
      .where(eq(goldenResults.assignmentId, assignmentId));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ grade: 1, correct: 0, context: "in_task" });

    const dup = await submit(rater.cookie, assignmentId, { grade: 3 });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: "already_submitted" });
  });

  it("suspends the rater after consecutiveWrong wrong answers when action='suspend'", async () => {
    const projectId = await makeProject("breaker-suspend", {
      goldenMixRatio: 1,
      breaker: { consecutiveWrong: 2, windowSize: 20, minAccuracy: 0.7, action: "suspend" },
    });
    const g1 = await makeGoldenTask(projectId, "bs1", 3);
    const g2 = await makeGoldenTask(projectId, "bs2", 3);
    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "bs@example.com",
      tenantId,
      projectId,
    });
    const a1 = await makeGoldenAssignment(g1, rater.userId);
    const a2 = await makeGoldenAssignment(g2, rater.userId);

    const first = await submit(rater.cookie, a1, { grade: 2 });
    expect(first.status).toBe(200);
    // One wrong answer is not enough.
    expect((await qualificationOf(projectId, rater.userId)).status).toBe("qualified");

    const second = await submit(rater.cookie, a2, { grade: 2 });
    expect(second.status).toBe(200);

    const qualification = await qualificationOf(projectId, rater.userId);
    expect(qualification).toMatchObject({
      status: "suspended",
      suspendReason: "consecutive",
    });
    expect(qualification.suspendedAt).not.toBeNull();

    // The dispatch gate now reports the suspension.
    const next = await SELF.fetch(`${BASE}/api/projects/${projectId}/tasks/next`, {
      headers: { cookie: rater.cookie },
    });
    expect(next.status).toBe(200);
    expect(await next.json()).toEqual({ task: null, qualification: "suspended" });
  });

  it("keeps the rater qualified when action='alert'", async () => {
    const projectId = await makeProject("breaker-alert", {
      goldenMixRatio: 1,
      breaker: { consecutiveWrong: 2, windowSize: 20, minAccuracy: 0.7, action: "alert" },
    });
    const g1 = await makeGoldenTask(projectId, "ba1", 3);
    const g2 = await makeGoldenTask(projectId, "ba2", 3);
    const rater = await makeQualifiedRater(db, env.SESSIONS, {
      email: "ba@example.com",
      tenantId,
      projectId,
    });
    const a1 = await makeGoldenAssignment(g1, rater.userId);
    const a2 = await makeGoldenAssignment(g2, rater.userId);

    await submit(rater.cookie, a1, { grade: 2 });
    await submit(rater.cookie, a2, { grade: 2 });

    // Alert writes nothing: the qualification row is untouched.
    const qualification = await qualificationOf(projectId, rater.userId);
    expect(qualification).toMatchObject({
      status: "qualified",
      suspendedAt: null,
      suspendReason: null,
    });

    // Dispatch continues: both golden tasks were answered (30-day window),
    // and no pair is available, so a plain { task: null } comes back —
    // crucially with no 'qualification' gate key.
    const next = await SELF.fetch(`${BASE}/api/projects/${projectId}/tasks/next`, {
      headers: { cookie: rater.cookie },
    });
    expect(next.status).toBe(200);
    expect(await next.json()).toEqual({ task: null });
  });
});
