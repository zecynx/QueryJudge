/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, count, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  assignments,
  evalRounds,
  goldLabels,
  goldenResults,
  goldenTasks,
  judgments,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  raterQualifications,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { getQualification } from "@queryjudge/core/judging/qualification";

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
let mainProjectId = ""; // examSize 4, examPassScore 0.75, pool of 6
let smallProjectId = ""; // default qc_config (examSize 30), pool of 2
let emptyProjectId = ""; // pool with a single INACTIVE task

let raterA: { cookie: string; userId: string }; // pass flow (boundary 3/4)
let raterB: { cookie: string; userId: string }; // fail + retake flow
let loner: { cookie: string; userId: string }; // no membership at all
let freshUser: { cookie: string; userId: string }; // never starts an exam
let otherTenantCookie = "";

let mainQueryId = "";
let smallQueryId = "";
let initialAssignmentId = ""; // kind='initial' on a real pair (main project)
let fixturePairId = "";

const OLDER = new Date(1_700_000_000_000);
const NEWER = new Date(1_800_000_000_000);

async function makeUser(
  email: string,
  role: MembershipRole | null,
  forTenant: string,
): Promise<{ cookie: string; userId: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name: email,
    passwordHash: "unused",
  });
  if (role !== null) {
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId,
      tenantId: forTenant,
      role,
    });
  }
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  return { cookie: `re_session=${token}`, userId };
}

async function makeGoldenTask(
  forProject: string,
  forQuery: string,
  productId: string,
  grade: number,
  active = 1,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id,
    projectId: forProject,
    queryId: forQuery,
    productId,
    grade,
    rationale: `rationale-${id}`,
    active,
  });
  return id;
}

async function makeSnapshot(
  forProject: string,
  productId: string,
  title: string,
  capturedAt: Date,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id,
    projectId: forProject,
    productId,
    title,
    category: "appliance",
    imageUrl: `http://img/${productId}`,
    price: "9.99",
    attrs: null,
    fingerprint: `fp-${id}`,
    roundId: null,
    capturedAt,
  });
  return id;
}

function postStart(cookie: string | null, projectId: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${projectId}/exam/start`, {
    method: "POST",
    headers: cookie ? { cookie } : {},
  });
}

function getNext(cookie: string | null, projectId: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${projectId}/exam/next`, {
    headers: cookie ? { cookie } : {},
  });
}

function submitExam(
  cookie: string | null,
  assignmentId: string,
  body: unknown,
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/exam/${assignmentId}/submit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function taskOfAssignment(assignmentId: string) {
  const rows = await db
    .select({ task: goldenTasks })
    .from(assignments)
    .innerJoin(goldenTasks, eq(assignments.goldenTaskId, goldenTasks.id))
    .where(eq(assignments.id, assignmentId))
    .limit(1);
  return rows[0].task;
}

interface ExamResult {
  score: number;
  passed: boolean;
  total: number;
  correct: number;
}

/** Drives the exam loop: next → submit until the batch is exhausted, then
 * returns the scoring result. `plan[i]` decides whether question i is
 * answered correctly (default: correct). */
async function answerExam(
  cookie: string,
  projectId: string,
  plan: boolean[] = [],
): Promise<ExamResult> {
  let i = 0;
  for (;;) {
    const res = await getNext(cookie, projectId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      question: { assignment_id: string } | null;
      result: ExamResult | null;
    };
    if (!body.question) {
      expect(body.result).not.toBeNull();
      return body.result!;
    }
    const correct = plan[i++] ?? true;
    const task = await taskOfAssignment(body.question.assignment_id);
    const grade = correct ? task.grade : (task.grade + 1) % 4;
    const sub = await submitExam(cookie, body.question.assignment_id, { grade });
    expect(sub.status).toBe(200);
    expect(await sub.json()).toEqual({ result: "recorded" });
  }
}

function collectKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      collectKeys(child, into);
    }
  }
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  const res = await SELF.fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
    }),
  });
  expect(res.status).toBe(200);
  const adminCookie = res.headers.get("set-cookie")!.split(";")[0];

  const adminRows = await db
    .select({ tenantId: users.tenantId })
    .from(users)
    .where(eq(users.email, "admin@example.com"));
  tenantId = adminRows[0].tenantId;

  for (const name of ["exam-main", "exam-small", "exam-empty"]) {
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    if (name === "exam-main") mainProjectId = id;
    if (name === "exam-small") smallProjectId = id;
    if (name === "exam-empty") emptyProjectId = id;
  }

  // main: 4 questions per exam, pass at 0.75 (3/4 exactly — boundary).
  await db
    .update(projects)
    .set({ qcConfig: JSON.stringify({ examSize: 4, examPassScore: 0.75 }) })
    .where(eq(projects.id, mainProjectId));

  raterA = await makeUser("rater-a@example.com", "rater", tenantId);
  raterB = await makeUser("rater-b@example.com", "rater", tenantId);
  loner = await makeUser("loner@example.com", null, tenantId);
  freshUser = await makeUser("fresh@example.com", "rater", tenantId);

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = (
    await makeUser("other@example.com", "tenant_admin", otherTenantId)
  ).cookie;

  mainQueryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: mainQueryId,
    projectId: mainProjectId,
    text: "咖啡机",
    hash: "hash-exam-coffee",
  });
  smallQueryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: smallQueryId,
    projectId: smallProjectId,
    text: "跑步机",
    hash: "hash-exam-treadmill",
  });
  const emptyQueryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: emptyQueryId,
    projectId: emptyProjectId,
    text: "吸尘器",
    hash: "hash-exam-vacuum",
  });

  // main pool: 6 active tasks, one snapshot per product.
  for (let i = 1; i <= 6; i++) {
    await makeGoldenTask(mainProjectId, mainQueryId, `pm-${i}`, i % 4);
    await makeSnapshot(mainProjectId, `pm-${i}`, `Main Product ${i}`, NEWER);
  }

  // small pool: 2 tasks. ps-1 has two snapshots (the later one must win);
  // ps-2 has none (product serializes as null).
  await makeGoldenTask(smallProjectId, smallQueryId, "ps-1", 2);
  await makeGoldenTask(smallProjectId, smallQueryId, "ps-2", 1);
  await makeSnapshot(smallProjectId, "ps-1", "PS Old Title", OLDER);
  await makeSnapshot(smallProjectId, "ps-1", "PS New Title", NEWER);

  // empty pool: the only task is delisted (active = 0).
  await makeGoldenTask(emptyProjectId, emptyQueryId, "pe-1", 2, 0);

  // A real pair + kind='initial' assignment in main, to prove exam answers
  // never touch the business judging flow (Review Focus 2) and that the
  // exam submit path refuses non-exam assignments.
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId,
    projectId: mainProjectId,
    name: "fixture-round",
  });
  const pairSnapshotId = await makeSnapshot(
    mainProjectId,
    "pm-pair",
    "Pair Product",
    NEWER,
  );
  fixturePairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: fixturePairId,
    roundId,
    queryId: mainQueryId,
    productId: "pm-pair",
    snapshotId: pairSnapshotId,
    rank: 1,
    status: "pending",
  });
  initialAssignmentId = crypto.randomUUID();
  await db.insert(assignments).values({
    id: initialAssignmentId,
    pairId: fixturePairId,
    userId: raterA.userId,
    kind: "initial",
    seq: 1,
    status: "assigned",
  });
});

describe("getQualification", () => {
  it("maps rater_qualifications rows to the three states", async () => {
    const userId = crypto.randomUUID();
    await db.insert(users).values({
      id: userId,
      tenantId,
      email: "qual@example.com",
      name: "qual",
      passwordHash: "unused",
    });

    expect(await getQualification(db, mainProjectId, userId)).toBe("required");

    await db.insert(raterQualifications).values({
      id: crypto.randomUUID(),
      projectId: mainProjectId,
      userId,
      status: "qualified",
      examScore: 0.9,
    });
    expect(await getQualification(db, mainProjectId, userId)).toBe("qualified");

    await db
      .update(raterQualifications)
      .set({ status: "suspended", suspendedAt: new Date() })
      .where(eq(raterQualifications.userId, userId));
    expect(await getQualification(db, mainProjectId, userId)).toBe("suspended");
  });
});

describe("exam API auth and tenancy", () => {
  it("returns 401 without a session", async () => {
    const start = await postStart(null, mainProjectId);
    expect(start.status).toBe(401);
    expect(await start.json()).toEqual({ error: "unauthorized" });

    const next = await getNext(null, mainProjectId);
    expect(next.status).toBe(401);

    const submit = await submitExam(null, crypto.randomUUID(), { grade: 1 });
    expect(submit.status).toBe(401);
  });

  it("returns 404 for a project owned by another tenant", async () => {
    const start = await postStart(otherTenantCookie, mainProjectId);
    expect(start.status).toBe(404);
    expect(await start.json()).toEqual({ error: "not_found" });

    const next = await getNext(otherTenantCookie, mainProjectId);
    expect(next.status).toBe(404);
  });
});

describe("POST /api/projects/:id/exam/start", () => {
  it("rejects an empty active pool with 409 golden_pool_empty", async () => {
    const res = await postStart(raterA.cookie, emptyProjectId);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "golden_pool_empty" });
  });

  it("draws exactly examSize tasks and is idempotent while unfinished", async () => {
    const first = await postStart(raterA.cookie, mainProjectId);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ exam: { total: 4 } });

    const rows = await db
      .select()
      .from(assignments)
      .where(
        and(eq(assignments.userId, raterA.userId), eq(assignments.kind, "exam")),
      );
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.pairId).toBeNull();
      expect(row.goldenTaskId).not.toBeNull();
      expect(row.status).toBe("assigned");
    }
    // One batch = one assigned_at timestamp.
    expect(new Set(rows.map((r) => r.assignedAt.getTime())).size).toBe(1);

    const second = await postStart(raterA.cookie, mainProjectId);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ exam: { total: 4 } });
    const after = await db
      .select()
      .from(assignments)
      .where(
        and(eq(assignments.userId, raterA.userId), eq(assignments.kind, "exam")),
      );
    expect(after).toHaveLength(4);
  });

  it("draws the whole pool when it is smaller than examSize", async () => {
    // smallProject uses the default qc_config (examSize 30) with 2 tasks.
    const res = await postStart(raterA.cookie, smallProjectId);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ exam: { total: 2 } });
  });

  it("lets any logged-in user start, membership not required", async () => {
    const res = await postStart(loner.cookie, mainProjectId);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ exam: { total: 4 } });
  });
});

describe("GET /api/projects/:id/exam/next", () => {
  it("returns null question and result when no exam was started", async () => {
    const res = await getNext(freshUser.cookie, mainProjectId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ question: null, result: null });
  });

  it("serves questions without leaking the standard answer", async () => {
    const res = await getNext(raterA.cookie, mainProjectId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      question: Record<string, unknown> & { assignment_id: string };
    };
    expect(Object.keys(body.question).sort()).toEqual([
      "assignment_id",
      "product",
      "query",
    ]);
    const keys = new Set<string>();
    collectKeys(body.question, keys);
    for (const forbidden of ["grade", "rationale", "correct", "use_count"]) {
      expect(keys.has(forbidden)).toBe(false);
    }

    const task = await taskOfAssignment(body.question.assignment_id);
    expect(body.question.query).toEqual({ text: "咖啡机" });
    expect(body.question.product).toMatchObject({
      title: `Main Product ${task.productId.slice(3)}`,
    });
  });

  it("presents the latest snapshot and null for snapshot-less products", async () => {
    // smallProject pool is 2, both drawn; answer order is random.
    const seen = new Map<string, unknown>();
    for (let i = 0; i < 2; i++) {
      const res = await getNext(raterA.cookie, smallProjectId);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        question: { assignment_id: string; product: unknown };
      };
      const task = await taskOfAssignment(body.question.assignment_id);
      seen.set(task.productId, body.question.product);
      // Answer so the next question is served.
      const sub = await submitExam(raterA.cookie, body.question.assignment_id, {
        grade: task.grade,
      });
      expect(sub.status).toBe(200);
    }
    expect(seen.get("ps-1")).toMatchObject({ title: "PS New Title" });
    expect(seen.get("ps-2")).toBeNull();
  });
});

describe("POST /api/exam/:assignmentId/submit", () => {
  it("records the answer without revealing correctness and bumps use_count", async () => {
    const next = await getNext(raterA.cookie, mainProjectId);
    const { question } = (await next.json()) as {
      question: { assignment_id: string };
    };
    const task = await taskOfAssignment(question.assignment_id);
    const wrongGrade = (task.grade + 1) % 4;

    const res = await submitExam(raterA.cookie, question.assignment_id, {
      grade: wrongGrade,
    });
    expect(res.status).toBe(200);
    // Anti-probing: the response never says whether the answer was right.
    expect(await res.json()).toEqual({ result: "recorded" });

    const stored = await db
      .select()
      .from(goldenResults)
      .where(eq(goldenResults.assignmentId, question.assignment_id));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      goldenTaskId: task.id,
      userId: raterA.userId,
      grade: wrongGrade,
      correct: 0,
      context: "exam",
    });

    const updatedTask = await db
      .select()
      .from(goldenTasks)
      .where(eq(goldenTasks.id, task.id));
    expect(updatedTask[0].useCount).toBe(task.useCount + 1);

    const assignment = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, question.assignment_id));
    expect(assignment[0].status).toBe("submitted");
    expect(assignment[0].submittedAt).not.toBeNull();
  });

  it("rejects a duplicate submission with 409 and no double-counting", async () => {
    const answered = await db
      .select()
      .from(goldenResults)
      .where(eq(goldenResults.userId, raterA.userId))
      .limit(1);
    const assignmentId = answered[0].assignmentId!;
    const before = await taskOfAssignment(assignmentId);

    const res = await submitExam(raterA.cookie, assignmentId, {
      grade: before.grade,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_submitted" });

    const stored = await db
      .select()
      .from(goldenResults)
      .where(eq(goldenResults.assignmentId, assignmentId));
    expect(stored).toHaveLength(1);
    const after = await taskOfAssignment(assignmentId);
    expect(after.useCount).toBe(before.useCount);
  });

  it("rejects invalid grades with 400", async () => {
    const next = await getNext(raterA.cookie, mainProjectId);
    const { question } = (await next.json()) as {
      question: { assignment_id: string };
    };
    for (const grade of [4, -1, 1.5, "2", undefined]) {
      const res = await submitExam(raterA.cookie, question.assignment_id, {
        grade,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_grade" });
    }
    // Still unanswered.
    const assignment = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, question.assignment_id));
    expect(assignment[0].status).toBe("assigned");
  });

  it("hides other users' and non-exam assignments as 404", async () => {
    const pending = await db
      .select()
      .from(assignments)
      .where(
        and(eq(assignments.userId, raterA.userId), eq(assignments.kind, "exam")),
      );
    const assigned = pending.find((a) => a.status === "assigned")!;

    const foreign = await submitExam(raterB.cookie, assigned.id, { grade: 1 });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: "not_found" });

    const notExam = await submitExam(raterA.cookie, initialAssignmentId, {
      grade: 1,
    });
    expect(notExam.status).toBe(404);

    const missing = await submitExam(raterA.cookie, crypto.randomUUID(), {
      grade: 1,
    });
    expect(missing.status).toBe(404);
  });
});

describe("exam scoring", () => {
  it("passes at the exact threshold and writes the qualification", async () => {
    // raterA answered 1 of 4 wrong above; 3 more correct → 3/4 = 0.75,
    // exactly examPassScore → passed (boundary is inclusive).
    const result = await answerExam(raterA.cookie, mainProjectId, [
      true,
      true,
      true,
    ]);
    expect(result).toEqual({ score: 0.75, passed: true, total: 4, correct: 3 });

    const quals = await db
      .select()
      .from(raterQualifications)
      .where(
        and(
          eq(raterQualifications.projectId, mainProjectId),
          eq(raterQualifications.userId, raterA.userId),
        ),
      );
    expect(quals).toHaveLength(1);
    expect(quals[0].status).toBe("qualified");
    expect(quals[0].examScore).toBe(0.75);
    expect(quals[0].qualifiedAt).not.toBeNull();
    expect(await getQualification(db, mainProjectId, raterA.userId)).toBe(
      "qualified",
    );

    // Scoring is idempotent: next again returns the same result and does
    // not duplicate the qualification row.
    const again = await getNext(raterA.cookie, mainProjectId);
    expect(await again.json()).toEqual({
      question: null,
      result: { score: 0.75, passed: true, total: 4, correct: 3 },
    });
    const qualsAfter = await db
      .select()
      .from(raterQualifications)
      .where(
        and(
          eq(raterQualifications.projectId, mainProjectId),
          eq(raterQualifications.userId, raterA.userId),
        ),
      );
    expect(qualsAfter).toHaveLength(1);
  });

  it("fails below the threshold, then a retake scores a fresh batch", async () => {
    const start = await postStart(raterB.cookie, mainProjectId);
    expect(start.status).toBe(201);
    const firstBatch = await db
      .select()
      .from(assignments)
      .where(
        and(eq(assignments.userId, raterB.userId), eq(assignments.kind, "exam")),
      );
    expect(firstBatch).toHaveLength(4);

    // 2/4 = 0.5 < 0.75 → failed; no qualification row is written.
    const failed = await answerExam(raterB.cookie, mainProjectId, [
      true,
      true,
      false,
      false,
    ]);
    expect(failed).toEqual({ score: 0.5, passed: false, total: 4, correct: 2 });
    expect(await getQualification(db, mainProjectId, raterB.userId)).toBe(
      "required",
    );
    const quals = await db
      .select()
      .from(raterQualifications)
      .where(
        and(
          eq(raterQualifications.projectId, mainProjectId),
          eq(raterQualifications.userId, raterB.userId),
        ),
      );
    expect(quals).toHaveLength(0);

    // Retake: a brand-new batch of assignments.
    const restart = await postStart(raterB.cookie, mainProjectId);
    expect(restart.status).toBe(201);
    expect(await restart.json()).toEqual({ exam: { total: 4 } });
    const allB = await db
      .select()
      .from(assignments)
      .where(
        and(eq(assignments.userId, raterB.userId), eq(assignments.kind, "exam")),
      );
    expect(allB).toHaveLength(8);
    const firstIds = new Set(firstBatch.map((a) => a.id));
    expect(allB.some((a) => !firstIds.has(a.id))).toBe(true);

    // 3/4 = 0.75 on the new batch only — old results must not pollute the
    // score (a merged count would be 5/8 = 0.625 and total 8).
    const passed = await answerExam(raterB.cookie, mainProjectId, [
      true,
      true,
      true,
      false,
    ]);
    expect(passed).toEqual({ score: 0.75, passed: true, total: 4, correct: 3 });
    expect(await getQualification(db, mainProjectId, raterB.userId)).toBe(
      "qualified",
    );
  });

  it("never touches pairs, judgments or gold labels (Review Focus 2)", async () => {
    const before = {
      judgments: (await db.select({ n: count() }).from(judgments))[0].n,
      goldLabels: (await db.select({ n: count() }).from(goldLabels))[0].n,
      pairs: (await db.select({ n: count() }).from(pairs))[0].n,
      initialAssignments: (
        await db
          .select({ n: count() })
          .from(assignments)
          .where(eq(assignments.kind, "initial"))
      )[0].n,
      goldenResults: (await db.select({ n: count() }).from(goldenResults))[0].n,
    };
    const useCountBefore = new Map(
      (await db.select().from(goldenTasks)).map((t) => [t.id, t.useCount]),
    );

    // loner (no membership) completes a full exam on main.
    const result = await answerExam(loner.cookie, mainProjectId);
    expect(result.total).toBe(4);
    expect(result.passed).toBe(true);

    const after = {
      judgments: (await db.select({ n: count() }).from(judgments))[0].n,
      goldLabels: (await db.select({ n: count() }).from(goldLabels))[0].n,
      pairs: (await db.select({ n: count() }).from(pairs))[0].n,
      initialAssignments: (
        await db
          .select({ n: count() })
          .from(assignments)
          .where(eq(assignments.kind, "initial"))
      )[0].n,
      goldenResults: (await db.select({ n: count() }).from(goldenResults))[0].n,
    };
    expect(after.judgments).toBe(before.judgments);
    expect(after.goldLabels).toBe(before.goldLabels);
    expect(after.pairs).toBe(before.pairs);
    expect(after.initialAssignments).toBe(before.initialAssignments);
    expect(after.goldenResults).toBe(before.goldenResults + 4);

    const fixturePair = await db
      .select()
      .from(pairs)
      .where(eq(pairs.id, fixturePairId));
    expect(fixturePair[0].status).toBe("pending");

    // use_count incremented exactly once per answered golden task.
    const lonerAssignments = await db
      .select()
      .from(assignments)
      .where(
        and(eq(assignments.userId, loner.userId), eq(assignments.kind, "exam")),
      );
    expect(lonerAssignments).toHaveLength(4);
    const tasksAfter = new Map(
      (await db.select().from(goldenTasks)).map((t) => [t.id, t.useCount]),
    );
    for (const a of lonerAssignments) {
      const taskId = a.goldenTaskId!;
      expect(tasksAfter.get(taskId)).toBe((useCountBefore.get(taskId) ?? 0) + 1);
    }
  });
});
