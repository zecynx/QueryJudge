import { SELF, applyD1Migrations, env, createDb } from "./helpers";
import type { Database, Env } from "./helpers";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldenResults,
  goldenTasks,
  judgments,
  llmConfigs,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  raterQualifications,
  resampleRecords,
  tenants,
  users,
  type MembershipRole,
} from "../src/db/schema";
import { parseDelimited } from "../src/judging/parse";

const BASE = "http://example.com";

/**
 * Hand-computed fixture (project "perf-main", levels=4). Time anchors UTC:
 *   E = 2026-11-20 10:00  (early batch)   N = 2026-11-21 10:00 (resample day)
 *   L = 2026-11-25 10:00  (late batch)
 * Filter window used below: from = 2026-11-23, to = 2026-11-28 (keeps L only).
 *
 * Pairs (h = human vote, arb = arbitration judgment, rec = resample record):
 *   R1 p1  fin: A h3@E, B h3@E                                    agree
 *   R1 p2  fin: A h1@E, B h2@E, arb1 0@E+1h; rec(o=0 @E+3h)       both overturned
 *   R1 p3  fin: A h2@L, B h1@L, arb1 2@L+1h                       A upheld, B overturned
 *   R1 p4  fin: A h2@L, B h2@L; rec(o=0 @L+1h) + rec(o=1 @L+2h)   agree; latest rec overturns
 *   R1 p5  fin: A h1@L, B h1@L; rec(o=0 @L+2h)                    agree; resample upheld
 *   R1 p6  rating: A h2@L                                          single vote (excluded)
 *   R1 p8  fin: A h2@E, L1 llm2@E+30m                             human_llm (1 human vote)
 *   R1 p9  fin: L1 llm3@E, B h1@E, arb1 2@E+1h; A resample-judgment g3@E+2h;
 *            rec(o=1 @E+2h)                                       L1/B overturned; arb1 overruled by resample
 *   R1 p10 fin: L1 llm1@L, A h1@L+30m                             L1 final agreement
 *   R1 p12 fin: reused 2@E, L1 llm3@L                             reused > votes priority probe
 *   R1 p13 fin: A h3@E, B h1@E, arb2 2@E+2h; rec(o=1 @E+3h)       both overturned; arb2 overruled
 *   R1 p15 fin: A h2@L, B h0@E                                    disagree; B's vote out of window
 *   R2 p7  fin: A h3@E, B h3@E; rec(o=1 @E+2h)                    round-filter target
 *   R2 p11 fin: L1 llm2@E, A h2@E+30m
 *   R2 p14 fin: A h2@E, B h0@E, arb1 1@E+1h                       both overturned
 *
 * Expected (unfiltered):
 *   A (rita-a): completed 13 (12 initial + 1 resample), daily 13/3,
 *     agreement 4/9 (p1,p4,p5,p7 agree of p1,p2,p3,p4,p5,p7,p13,p14,p15),
 *     overturned 3/4 (p2,p13,p14; p3 upheld), resample_ov 3/5 (p4,p7,p13 of
 *     p2,p4,p5,p7,p13), golden 1/2
 *   B (rob-b): completed 10, daily 10/2, agreement 4/9, overturned 5/5,
 *     resample_ov 4/6 (p4,p7,p9,p13 of p2,p4,p5,p7,p9,p13), golden 1/1
 *   arb1: arbitrated 4 (p2,p3,p9,p14), upheld 1/2 (p2 held, p9 overturned)
 *   arb2: arbitrated 1 (p13), upheld 0/1
 *   L1: judged 5, overturned 1/1 (p9), final_agreement 3/5 (p8,p10,p11)
 *   L2: judged 0, rates null; carol-c: qualified, zero activity → nulls
 */

interface RaterRow {
  user_id: string;
  name: string;
  completed: number;
  daily_avg: number | null;
  agreement_rate: number | null;
  overturned_rate: number | null;
  resample_overturned_rate: number | null;
  golden_accuracy: number | null;
}

interface ArbitratorRow {
  user_id: string;
  name: string;
  arbitrated: number;
  upheld_rate: number | null;
}

interface LlmJudgeRow {
  llm_config_id: string;
  name: string;
  model: string;
  judged: number;
  overturned_rate: number | null;
  final_agreement_rate: number | null;
}

interface PerfBody {
  raters: RaterRow[];
  arbitrators: ArbitratorRow[];
  llm_judges: LlmJudgeRow[];
}

let db: Database;
let tenantId = "";

let projectId = "";
let emptyProjectId = "";
let otherProjectId = "";
let round1Id = "";
let round2Id = "";
let otherProjectRoundId = "";

let raterAId = "";
let raterBId = "";
let carolId = "";
let arb1Id = "";
let arb2Id = "";
let llm1Id = "";
let llm2Id = "";
let goldenTaskId = "";

let pmCookie = "";
let adminCookie = "";
let raterCookie = "";
let outsiderCookie = "";

const E = new Date(Date.UTC(2026, 10, 20, 10));
const N = new Date(Date.UTC(2026, 10, 21, 10));
const L = new Date(Date.UTC(2026, 10, 25, 10));
const plus = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);
const FROM = Math.floor(Date.UTC(2026, 10, 23) / 1000);
const TO = Math.floor(Date.UTC(2026, 10, 28) / 1000);

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name: email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId: forTenant,
    role,
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  return { userId, cookie: `re_session=${token}` };
}

async function qualify(userId: string, forProject: string): Promise<void> {
  await db.insert(raterQualifications).values({
    id: crypto.randomUUID(),
    projectId: forProject,
    userId,
    status: "qualified",
    examScore: 1,
    qualifiedAt: new Date(),
  });
}

async function makeProject(name: string, forTenant?: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(projects).values({ id, tenantId: forTenant ?? tenantId, name });
  return id;
}

async function makeQuery(forProject: string, text: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(queries).values({
    id,
    projectId: forProject,
    text,
    hash: `hash-${id}`,
  });
  return id;
}

async function makeRound(
  forProject: string,
  name: string,
  status: "draft" | "rating" | "arbitrating" | "done",
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(evalRounds).values({ id, projectId: forProject, name, status });
  return id;
}

async function makePair(
  forProject: string,
  roundId: string,
  queryId: string,
  productId: string,
  rank: number,
  status: "pending" | "rating" | "arbitration" | "finalized",
): Promise<string> {
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId: forProject,
    productId,
    title: `Product ${productId}`,
    fingerprint: `fp-${productId}`,
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId,
    snapshotId,
    rank,
    status,
  });
  return pairId;
}

async function addVote(
  pairId: string,
  source: "human" | "arbitration" | "reused" | "resample" | "llm",
  grade: number,
  opts: { judgeId?: string; llmConfigId?: string; createdAt: Date },
): Promise<void> {
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    source,
    grade,
    judgeId: opts.judgeId ?? null,
    llmConfigId: opts.llmConfigId ?? null,
    createdAt: opts.createdAt,
  });
}

/** Inserts the arbitration record and its judgment row (one submit writes both). */
async function addArbitration(
  pairId: string,
  arbitratorId: string,
  grade: number,
  createdAt: Date,
): Promise<void> {
  await db.insert(arbitrations).values({
    id: crypto.randomUUID(),
    pairId,
    arbitratorId,
    grade,
    reason: "ruling",
    overruledAssignmentIds: "[]",
    createdAt,
  });
  await addVote(pairId, "arbitration", grade, { judgeId: arbitratorId, createdAt });
}

async function addAssignment(opts: {
  userId: string;
  kind: "initial" | "resample" | "exam" | "golden";
  status: "assigned" | "submitted" | "expired";
  pairId?: string;
  goldenTaskId?: string;
  roundId?: string;
  submittedAt?: Date;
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
    roundId: opts.roundId ?? null,
    submittedAt: opts.submittedAt ?? null,
  });
  return id;
}

async function addResampleRecord(
  roundId: string,
  pairId: string,
  originalGrade: number,
  regrade: number,
  overturned: number,
  createdAt: Date,
): Promise<void> {
  await db.insert(resampleRecords).values({
    id: crypto.randomUUID(),
    roundId,
    pairId,
    originalGrade,
    regrade,
    overturned,
    createdAt,
  });
}

function fetchPerf(project: string, cookie?: string, query = ""): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${project}/performance${query}`, {
    headers: cookie ? { cookie } : {},
  });
}

function fetchCsv(project: string, cookie?: string, query = ""): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${project}/performance.csv${query}`, {
    headers: cookie ? { cookie } : {},
  });
}

function rater(body: PerfBody, userId: string): RaterRow {
  const row = body.raters.find((r) => r.user_id === userId);
  expect(row, `rater ${userId} present`).toBeDefined();
  return row as RaterRow;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Perf Tenant" });
  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Perf Other" });

  pmCookie = (await makeUser("pm@perf.example.com", "project_manager", tenantId)).cookie;
  adminCookie = (await makeUser("admin@perf.example.com", "tenant_admin", tenantId)).cookie;
  // A rater without a qualification row or any activity in the project:
  // 403 on the endpoint and absent from the report.
  raterCookie = (await makeUser("rater@perf.example.com", "rater", tenantId)).cookie;
  outsiderCookie = (
    await makeUser("outsider@perf.example.com", "project_manager", otherTenantId)
  ).cookie;

  raterAId = (await makeUser("rita-a@perf.example.com", "rater", tenantId)).userId;
  raterBId = (await makeUser("rob-b@perf.example.com", "rater", tenantId)).userId;
  carolId = (await makeUser("carol-c@perf.example.com", "rater", tenantId)).userId;
  arb1Id = (await makeUser("arb-one@perf.example.com", "arbitrator", tenantId)).userId;
  arb2Id = (await makeUser("arb-two@perf.example.com", "arbitrator", tenantId)).userId;

  projectId = await makeProject("perf-main");
  emptyProjectId = await makeProject("perf-empty");
  otherProjectId = await makeProject("perf-other");
  await qualify(raterAId, projectId);
  await qualify(raterBId, projectId);
  await qualify(carolId, projectId);

  const q1 = await makeQuery(projectId, "perf query");
  round1Id = await makeRound(projectId, "round-one", "done");
  round2Id = await makeRound(projectId, "round-two", "done");
  otherProjectRoundId = await makeRound(otherProjectId, "round-other", "done");

  llm1Id = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id: llm1Id,
    projectId,
    name: "alpha-judge",
    provider: "openai_compatible",
    endpoint: "https://llm.example.com",
    model: "gpt-4o-mini",
    promptTemplate: "tpl",
  });
  llm2Id = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id: llm2Id,
    projectId,
    name: "beta-judge",
    provider: "openai_compatible",
    endpoint: "https://llm.example.com",
    model: "claude-x",
    promptTemplate: "tpl",
  });

  goldenTaskId = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id: goldenTaskId,
    projectId,
    queryId: q1,
    productId: "g-1",
    grade: 2,
    rationale: "boundary case",
  });

  // --- Round 1 pairs -------------------------------------------------------
  const p1 = await makePair(projectId, round1Id, q1, "pf-p1", 1, "finalized");
  await addVote(p1, "human", 3, { judgeId: raterAId, createdAt: E });
  await addVote(p1, "human", 3, { judgeId: raterBId, createdAt: plus(E, 1) });

  const p2 = await makePair(projectId, round1Id, q1, "pf-p2", 2, "finalized");
  await addVote(p2, "human", 1, { judgeId: raterAId, createdAt: E });
  await addVote(p2, "human", 2, { judgeId: raterBId, createdAt: plus(E, 1) });
  await addArbitration(p2, arb1Id, 0, plus(E, 60));
  await addResampleRecord(round1Id, p2, 0, 0, 0, plus(E, 180));

  const p3 = await makePair(projectId, round1Id, q1, "pf-p3", 3, "finalized");
  await addVote(p3, "human", 2, { judgeId: raterAId, createdAt: L });
  await addVote(p3, "human", 1, { judgeId: raterBId, createdAt: plus(L, 1) });
  await addArbitration(p3, arb1Id, 2, plus(L, 60));

  const p4 = await makePair(projectId, round1Id, q1, "pf-p4", 4, "finalized");
  await addVote(p4, "human", 2, { judgeId: raterAId, createdAt: L });
  await addVote(p4, "human", 2, { judgeId: raterBId, createdAt: plus(L, 1) });
  // M4 duplicate-record backlog: the LATEST record (overturned) must win.
  await addResampleRecord(round1Id, p4, 2, 2, 0, plus(L, 60));
  await addResampleRecord(round1Id, p4, 2, 0, 1, plus(L, 120));

  const p5 = await makePair(projectId, round1Id, q1, "pf-p5", 5, "finalized");
  await addVote(p5, "human", 1, { judgeId: raterAId, createdAt: L });
  await addVote(p5, "human", 1, { judgeId: raterBId, createdAt: plus(L, 1) });
  await addResampleRecord(round1Id, p5, 1, 1, 0, plus(L, 120));

  const p6 = await makePair(projectId, round1Id, q1, "pf-p6", 6, "rating");
  await addVote(p6, "human", 2, { judgeId: raterAId, createdAt: L });

  const p8 = await makePair(projectId, round1Id, q1, "pf-p8", 8, "finalized");
  await addVote(p8, "human", 2, { judgeId: raterAId, createdAt: E });
  await addVote(p8, "llm", 2, { llmConfigId: llm1Id, createdAt: plus(E, 30) });

  const p9 = await makePair(projectId, round1Id, q1, "pf-p9", 9, "finalized");
  await addVote(p9, "llm", 3, { llmConfigId: llm1Id, createdAt: E });
  await addVote(p9, "human", 1, { judgeId: raterBId, createdAt: plus(E, 1) });
  await addArbitration(p9, arb1Id, 2, plus(E, 60));
  // A's resample re-grade (audit-only source) plus the overturn record.
  await addVote(p9, "resample", 3, { judgeId: raterAId, createdAt: plus(E, 120) });
  await addResampleRecord(round1Id, p9, 2, 3, 1, plus(E, 120));

  const p10 = await makePair(projectId, round1Id, q1, "pf-p10", 10, "finalized");
  await addVote(p10, "llm", 1, { llmConfigId: llm1Id, createdAt: L });
  await addVote(p10, "human", 1, { judgeId: raterAId, createdAt: plus(L, 30) });

  const p12 = await makePair(projectId, round1Id, q1, "pf-p12", 12, "finalized");
  await addVote(p12, "reused", 2, { createdAt: E });
  await addVote(p12, "llm", 3, { llmConfigId: llm1Id, createdAt: L });

  const p13 = await makePair(projectId, round1Id, q1, "pf-p13", 13, "finalized");
  await addVote(p13, "human", 3, { judgeId: raterAId, createdAt: E });
  await addVote(p13, "human", 1, { judgeId: raterBId, createdAt: plus(E, 1) });
  await addArbitration(p13, arb2Id, 2, plus(E, 120));
  await addResampleRecord(round1Id, p13, 2, 3, 1, plus(E, 180));

  // A's late vote is in the filter window; B's early vote is outside it —
  // the pair still counts for A's agreement (pair state is not time-filtered).
  const p15 = await makePair(projectId, round1Id, q1, "pf-p15", 15, "finalized");
  await addVote(p15, "human", 2, { judgeId: raterAId, createdAt: L });
  await addVote(p15, "human", 0, { judgeId: raterBId, createdAt: E });

  // --- Round 2 pairs -------------------------------------------------------
  const p7 = await makePair(projectId, round2Id, q1, "pf-p7", 7, "finalized");
  await addVote(p7, "human", 3, { judgeId: raterAId, createdAt: E });
  await addVote(p7, "human", 3, { judgeId: raterBId, createdAt: plus(E, 1) });
  await addResampleRecord(round2Id, p7, 3, 1, 1, plus(E, 120));

  const p11 = await makePair(projectId, round2Id, q1, "pf-p11", 11, "finalized");
  await addVote(p11, "llm", 2, { llmConfigId: llm1Id, createdAt: E });
  await addVote(p11, "human", 2, { judgeId: raterAId, createdAt: plus(E, 30) });

  const p14 = await makePair(projectId, round2Id, q1, "pf-p14", 14, "finalized");
  await addVote(p14, "human", 2, { judgeId: raterAId, createdAt: E });
  await addVote(p14, "human", 0, { judgeId: raterBId, createdAt: plus(E, 1) });
  await addArbitration(p14, arb1Id, 1, plus(E, 60));

  // --- Assignments ---------------------------------------------------------
  const aInitial: Array<[string, Date]> = [
    [p1, E],
    [p2, E],
    [p3, L],
    [p4, L],
    [p5, L],
    [p6, L],
    [p7, E],
    [p8, E],
    [p10, L],
    [p13, E],
    [p14, E],
    [p15, L],
  ];
  for (const [pairId, day] of aInitial) {
    await addAssignment({
      userId: raterAId,
      kind: "initial",
      status: "submitted",
      pairId,
      submittedAt: day,
    });
  }
  await addAssignment({
    userId: raterAId,
    kind: "resample",
    status: "submitted",
    pairId: p9,
    submittedAt: N,
  });
  // Not submitted / expired assignments never count as completed.
  await addAssignment({ userId: raterAId, kind: "initial", status: "assigned", pairId: p11 });
  await addAssignment({ userId: raterAId, kind: "initial", status: "expired", pairId: p12 });

  const bInitial: Array<[string, Date]> = [
    [p1, E],
    [p2, E],
    [p3, L],
    [p4, L],
    [p5, L],
    [p7, E],
    [p9, E],
    [p13, E],
    [p14, E],
    [p15, E],
  ];
  for (const [pairId, day] of bInitial) {
    await addAssignment({
      userId: raterBId,
      kind: "initial",
      status: "submitted",
      pairId,
      submittedAt: day,
    });
  }

  // --- Golden results ------------------------------------------------------
  const ga1 = await addAssignment({
    userId: raterAId,
    kind: "golden",
    status: "submitted",
    goldenTaskId,
    roundId: round1Id,
    submittedAt: L,
  });
  const ga2 = await addAssignment({
    userId: raterAId,
    kind: "golden",
    status: "submitted",
    goldenTaskId,
    roundId: round2Id,
    submittedAt: E,
  });
  const ex1 = await addAssignment({
    userId: raterBId,
    kind: "exam",
    status: "submitted",
    goldenTaskId,
    submittedAt: E,
  });
  await db.insert(goldenResults).values({
    id: crypto.randomUUID(),
    goldenTaskId,
    userId: raterAId,
    assignmentId: ga1,
    grade: 2,
    correct: 1,
    context: "in_task",
    createdAt: L,
  });
  await db.insert(goldenResults).values({
    id: crypto.randomUUID(),
    goldenTaskId,
    userId: raterAId,
    assignmentId: ga2,
    grade: 1,
    correct: 0,
    context: "in_task",
    createdAt: E,
  });
  await db.insert(goldenResults).values({
    id: crypto.randomUUID(),
    goldenTaskId,
    userId: raterBId,
    assignmentId: ex1,
    grade: 2,
    correct: 1,
    context: "exam",
    createdAt: E,
  });
});

describe("GET /api/projects/:id/performance", () => {
  it("computes the six rater metrics from mixed data", async () => {
    const res = await fetchPerf(projectId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();

    // Roster order: qualified raters sorted by name, including zero-activity
    // carol-c; the unqualified, inactive rater never appears.
    expect(body.raters.map((r) => r.user_id)).toEqual([carolId, raterAId, raterBId]);

    const a = rater(body, raterAId);
    expect(a.name).toBe("rita-a@perf.example.com");
    expect(a.completed).toBe(13);
    expect(a.daily_avg).toBeCloseTo(13 / 3, 10);
    expect(a.agreement_rate).toBeCloseTo(4 / 9, 10);
    expect(a.overturned_rate).toBeCloseTo(0.75, 10);
    expect(a.resample_overturned_rate).toBeCloseTo(0.6, 10);
    expect(a.golden_accuracy).toBeCloseTo(0.5, 10);

    const b = rater(body, raterBId);
    expect(b.completed).toBe(10);
    expect(b.daily_avg).toBeCloseTo(5, 10);
    expect(b.agreement_rate).toBeCloseTo(4 / 9, 10);
    expect(b.overturned_rate).toBeCloseTo(1, 10);
    expect(b.resample_overturned_rate).toBeCloseTo(4 / 6, 10);
    expect(b.golden_accuracy).toBeCloseTo(1, 10);

    // Qualified but idle: zero counts, every ratio null (0/0 guards).
    const carol = rater(body, carolId);
    expect(carol).toEqual({
      user_id: carolId,
      name: "carol-c@perf.example.com",
      completed: 0,
      daily_avg: null,
      agreement_rate: null,
      overturned_rate: null,
      resample_overturned_rate: null,
      golden_accuracy: null,
    });
  });

  it("computes arbitrator and llm judge metrics", async () => {
    const res = await fetchPerf(projectId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();

    expect(body.arbitrators.map((r) => r.user_id)).toEqual([arb1Id, arb2Id]);
    expect(body.arbitrators[0]).toEqual({
      user_id: arb1Id,
      name: "arb-one@perf.example.com",
      arbitrated: 4,
      upheld_rate: expect.closeTo(0.5, 10),
    });
    expect(body.arbitrators[1]).toEqual({
      user_id: arb2Id,
      name: "arb-two@perf.example.com",
      arbitrated: 1,
      upheld_rate: expect.closeTo(0, 10),
    });

    expect(body.llm_judges.map((r) => r.llm_config_id)).toEqual([llm1Id, llm2Id]);
    expect(body.llm_judges[0]).toEqual({
      llm_config_id: llm1Id,
      name: "alpha-judge",
      model: "gpt-4o-mini",
      judged: 5,
      overturned_rate: expect.closeTo(1, 10),
      // p8 ✓, p9 ✗, p10 ✓, p11 ✓, p12 ✗ (reused label outranks the vote).
      final_agreement_rate: expect.closeTo(0.6, 10),
    });
    expect(body.llm_judges[1]).toEqual({
      llm_config_id: llm2Id,
      name: "beta-judge",
      model: "claude-x",
      judged: 0,
      overturned_rate: null,
      final_agreement_rate: null,
    });
  });

  it("returns an empty report for a project with no data", async () => {
    const res = await fetchPerf(emptyProjectId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();
    expect(body.raters).toEqual([]);
    expect(body.llm_judges).toEqual([]);
    // Tenant arbitrator roster still lists with zero counts and null rates.
    expect(body.arbitrators).toEqual([
      { user_id: arb1Id, name: "arb-one@perf.example.com", arbitrated: 0, upheld_rate: null },
      { user_id: arb2Id, name: "arb-two@perf.example.com", arbitrated: 0, upheld_rate: null },
    ]);
  });

  it("filters votes and counts by from/to on each row's own timestamp", async () => {
    const res = await fetchPerf(projectId, pmCookie, `?from=${FROM}&to=${TO}`);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();

    const a = rater(body, raterAId);
    expect(a.completed).toBe(6); // p3,p4,p5,p6,p10,p15 — all submitted @L
    expect(a.daily_avg).toBeCloseTo(6, 10);
    // Subjects: p3 ✗, p4 ✓, p5 ✓, p15 ✗ (B's out-of-window vote still pairs).
    expect(a.agreement_rate).toBeCloseTo(0.5, 10);
    expect(a.overturned_rate).toBeCloseTo(0, 10); // p3 upheld (arb 2 == A's 2)
    expect(a.resample_overturned_rate).toBeCloseTo(0.5, 10); // p4 ✓, p5 ✗
    expect(a.golden_accuracy).toBeCloseTo(1, 10); // only the @L result

    const b = rater(body, raterBId);
    expect(b.completed).toBe(3);
    expect(b.daily_avg).toBeCloseTo(3, 10);
    expect(b.agreement_rate).toBeCloseTo(2 / 3, 10);
    expect(b.overturned_rate).toBeCloseTo(1, 10);
    expect(b.resample_overturned_rate).toBeCloseTo(0.5, 10);
    expect(b.golden_accuracy).toBeNull(); // exam result is out of range

    expect(body.arbitrators[0]).toEqual({
      user_id: arb1Id,
      name: "arb-one@perf.example.com",
      arbitrated: 1, // p3 only
      upheld_rate: null, // p3 was never resampled
    });
    expect(body.arbitrators[1]?.arbitrated).toBe(0);
    expect(body.arbitrators[1]?.upheld_rate).toBeNull();

    expect(body.llm_judges[0]).toEqual({
      llm_config_id: llm1Id,
      name: "alpha-judge",
      model: "gpt-4o-mini",
      judged: 2, // p10, p12
      overturned_rate: null,
      final_agreement_rate: expect.closeTo(0.5, 10), // p10 ✓, p12 ✗
    });
  });

  it("honours a to-only bound", async () => {
    const to = Math.floor(Date.UTC(2026, 10, 22) / 1000);
    const res = await fetchPerf(projectId, pmCookie, `?to=${to}`);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();
    const a = rater(body, raterAId);
    expect(a.completed).toBe(7); // six @E initial + the @N resample
    expect(a.daily_avg).toBeCloseTo(3.5, 10);
    // Subjects: p1 ✓, p2 ✗, p7 ✓, p13 ✗, p14 ✗ (p8 excluded — one human vote).
    expect(a.agreement_rate).toBeCloseTo(0.4, 10);
    expect(a.golden_accuracy).toBeCloseTo(0, 10); // only the @E miss
  });

  it("filters by round_id across all three blocks", async () => {
    const res = await fetchPerf(projectId, pmCookie, `?round_id=${round1Id}`);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();

    const a = rater(body, raterAId);
    expect(a.completed).toBe(11); // p7 + p14 (round 2) drop out
    expect(a.daily_avg).toBeCloseTo(11 / 3, 10);
    expect(a.agreement_rate).toBeCloseTo(3 / 7, 10);
    expect(a.overturned_rate).toBeCloseTo(2 / 3, 10); // p2 ✓, p3 ✗, p13 ✓
    expect(a.resample_overturned_rate).toBeCloseTo(0.5, 10); // p7 drops out
    expect(a.golden_accuracy).toBeCloseTo(1, 10); // only the round-1 result

    const b = rater(body, raterBId);
    expect(b.completed).toBe(8);
    expect(b.agreement_rate).toBeCloseTo(3 / 7, 10);
    expect(b.golden_accuracy).toBeNull(); // exam result has no round

    expect(body.arbitrators[0]?.arbitrated).toBe(3); // p14 is round 2
    expect(body.arbitrators[0]?.upheld_rate).toBeCloseTo(0.5, 10);
    expect(body.llm_judges[0]?.judged).toBe(4); // p11 is round 2
    expect(body.llm_judges[0]?.final_agreement_rate).toBeCloseTo(0.5, 10);
  });

  it("keeps null and zero distinct for an all-wrong round filter", async () => {
    const res = await fetchPerf(projectId, pmCookie, `?round_id=${round2Id}`);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();

    const a = rater(body, raterAId);
    expect(a.completed).toBe(2); // p7 + p14
    expect(a.daily_avg).toBeCloseTo(2, 10);
    expect(a.agreement_rate).toBeCloseTo(0.5, 10); // p7 ✓, p14 ✗
    expect(a.overturned_rate).toBeCloseTo(1, 10); // p14 (arb 1 ≠ A's 2)
    expect(a.resample_overturned_rate).toBeCloseTo(1, 10); // p7
    expect(a.golden_accuracy).toBeCloseTo(0, 10); // answered, but wrong

    expect(body.arbitrators[0]?.arbitrated).toBe(1); // p14
    expect(body.arbitrators[0]?.upheld_rate).toBeNull(); // p14 never resampled
    expect(body.llm_judges[0]?.judged).toBe(1); // p11
    expect(body.llm_judges[0]?.final_agreement_rate).toBeCloseTo(1, 10);
  });

  it("returns 404 for a round of another project or an unknown round", async () => {
    for (const roundId of [otherProjectRoundId, crypto.randomUUID()]) {
      const res = await fetchPerf(projectId, pmCookie, `?round_id=${roundId}`);
      expect(res.status, roundId).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("enforces access control: rater 403, anonymous 401, cross-tenant 404, admin 200", async () => {
    const forbidden = await fetchPerf(projectId, raterCookie);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "forbidden" });

    const anon = await fetchPerf(projectId);
    expect(anon.status).toBe(401);

    const cross = await fetchPerf(projectId, outsiderCookie);
    expect(cross.status).toBe(404);
    expect(await cross.json()).toEqual({ error: "not_found" });

    const missing = await fetchPerf(crypto.randomUUID(), pmCookie);
    expect(missing.status).toBe(404);

    const admin = await fetchPerf(projectId, adminCookie);
    expect(admin.status).toBe(200);
  });
});

describe("GET /api/projects/:id/performance.csv", () => {
  it("exports three BOM-prefixed sections with 3-decimal rates and empty nulls", async () => {
    const res = await fetchCsv(projectId, pmCookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");

    // Node's Response.text() strips a leading BOM; decode the bytes with
    // ignoreBOM so the asserted U+FEFF prefix is observable (workerd's text()
    // preserves it).
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await res.arrayBuffer(),
    );
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split("\n");

    expect(lines[0]).toBe("RATERS");
    expect(lines[1]).toBe(
      "user_id,name,completed,daily_avg,agreement_rate,overturned_rate,resample_overturned_rate,golden_accuracy",
    );
    expect(lines[2]).toBe(`${carolId},carol-c@perf.example.com,0,,,,,`);
    expect(lines[3]).toBe(
      `${raterAId},rita-a@perf.example.com,13,4.333,0.444,0.750,0.600,0.500`,
    );
    expect(lines[4]).toBe(
      `${raterBId},rob-b@perf.example.com,10,5.000,0.444,1.000,0.667,1.000`,
    );

    const arbHeader = lines.indexOf("ARBITRATORS");
    expect(arbHeader).toBe(5);
    expect(lines[arbHeader + 1]).toBe("user_id,name,arbitrated,upheld_rate");
    expect(lines[arbHeader + 2]).toBe(`${arb1Id},arb-one@perf.example.com,4,0.500`);
    expect(lines[arbHeader + 3]).toBe(`${arb2Id},arb-two@perf.example.com,1,0.000`);

    const llmHeader = lines.indexOf("LLM_JUDGES");
    expect(llmHeader).toBe(arbHeader + 4);
    expect(lines[llmHeader + 1]).toBe(
      "llm_config_id,name,model,judged,overturned_rate,final_agreement_rate",
    );
    expect(lines[llmHeader + 2]).toBe(`${llm1Id},alpha-judge,gpt-4o-mini,5,1.000,0.600`);
    expect(lines[llmHeader + 3]).toBe(`${llm2Id},beta-judge,claude-x,0,,`);
    expect(lines).toHaveLength(llmHeader + 5); // trailing newline after the last row
  });

  it("applies the same filters as the JSON endpoint", async () => {
    const res = await fetchCsv(projectId, pmCookie, `?from=${FROM}&to=${TO}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain(
      `${raterAId},rita-a@perf.example.com,6,6.000,0.500,0.000,0.500,1.000`,
    );
    expect(text).toContain(`${raterBId},rob-b@perf.example.com,3,3.000,0.667,1.000,0.500,`);
  });

  it("enforces the same access control as the JSON endpoint", async () => {
    expect((await fetchCsv(projectId, raterCookie)).status).toBe(403);
    expect((await fetchCsv(projectId)).status).toBe(401);
    expect((await fetchCsv(projectId, outsiderCookie)).status).toBe(404);
    expect((await fetchCsv(projectId, adminCookie)).status).toBe(200);
  });

  it("escapes formula-injection metacharacters in rater and LLM config names", async () => {
    const formulaProjectId = await makeProject("perf-formula");
    const formulaRaterId = (
      await makeUser("+rater@perf.example.com", "rater", tenantId)
    ).userId;
    await qualify(formulaRaterId, formulaProjectId);

    const evilLlmId = crypto.randomUUID();
    await db.insert(llmConfigs).values({
      id: evilLlmId,
      projectId: formulaProjectId,
      name: '=HYPERLINK("http://evil")',
      provider: "openai_compatible",
      endpoint: "https://llm.example.com",
      model: "@SUM(1+1)",
      promptTemplate: "tpl",
    });

    const res = await fetchCsv(formulaProjectId, pmCookie);
    expect(res.status).toBe(200);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await res.arrayBuffer(),
    );
    const lines = text.slice(1).split("\n");

    const raterHeader = lines.indexOf("RATERS");
    const raterRows = parseDelimited(
      `${lines[raterHeader + 1]}\n${lines[raterHeader + 2]}\n`,
      "csv",
    );
    const raterRow = raterRows.find((r) => r.user_id === formulaRaterId);
    expect(raterRow).toBeDefined();
    expect(raterRow!.name).toBe("'+rater@perf.example.com");

    const llmHeader = lines.indexOf("LLM_JUDGES");
    const llmRows = parseDelimited(
      `${lines[llmHeader + 1]}\n${lines[llmHeader + 2]}\n`,
      "csv",
    );
    const llmRow = llmRows.find((r) => r.llm_config_id === evilLlmId);
    expect(llmRow).toBeDefined();
    expect(llmRow!.name).toBe("'=HYPERLINK(\"http://evil\")");
    expect(llmRow!.model).toBe("'@SUM(1+1)");

    // Normal cells keep their original value without an apostrophe prefix.
    const mainText = await (await fetchCsv(projectId, pmCookie)).text();
    expect(mainText).toContain("alpha-judge,gpt-4o-mini");
  });
});

describe("performance at scale", () => {
  it("handles a 105-pair round filter without hitting D1's bind cap", async () => {
    const bigProjectId = await makeProject("perf-big");
    const bigRoundId = await makeRound(bigProjectId, "round-big", "done");
    const bigQueryId = await makeQuery(bigProjectId, "big query");
    const bigA = (await makeUser("big-a@perf.example.com", "rater", tenantId)).userId;
    const bigB = (await makeUser("big-b@perf.example.com", "rater", tenantId)).userId;
    await qualify(bigA, bigProjectId);
    await qualify(bigB, bigProjectId);

    for (let rank = 1; rank <= 105; rank++) {
      const pairId = await makePair(
        bigProjectId,
        bigRoundId,
        bigQueryId,
        `big-p${rank}`,
        rank,
        "finalized",
      );
      await addVote(pairId, "human", 2, { judgeId: bigA, createdAt: E });
      await addVote(pairId, "human", 2, { judgeId: bigB, createdAt: plus(E, 1) });
      await addAssignment({
        userId: bigA,
        kind: "initial",
        status: "submitted",
        pairId,
        submittedAt: E,
      });
      await addAssignment({
        userId: bigB,
        kind: "initial",
        status: "submitted",
        pairId,
        submittedAt: E,
      });
    }

    const res = await fetchPerf(bigProjectId, pmCookie, `?round_id=${bigRoundId}`);
    expect(res.status).toBe(200);
    const body = await res.json<PerfBody>();
    expect(body.raters).toHaveLength(2);
    for (const row of body.raters) {
      expect(row.completed).toBe(105);
      expect(row.daily_avg).toBeCloseTo(105, 10);
      expect(row.agreement_rate).toBeCloseTo(1, 10);
      expect(row.overturned_rate).toBeNull();
      expect(row.resample_overturned_rate).toBeNull();
      expect(row.golden_accuracy).toBeNull();
    }
  });
});

describe("GET /api/projects/:id/judgments — admin drilldown", () => {
  let jProject = "";
  let jRound1 = "";
  let jRound2 = "";
  let jRitaId = "";
  let jRobId = "";
  let jArbId = "";
  let jRaterCookie = "";
  let jPmCookie = "";
  let jLlmId = "";
  const t1 = new Date("2026-11-10T08:00:00Z");
  const t2 = new Date("2026-11-10T09:00:00Z");
  const t3 = new Date("2026-11-10T10:00:00Z");
  const t4 = new Date("2026-11-10T11:00:00Z");

  interface JudgmentRow {
    id: string;
    judge_name: string | null;
    source: string;
    grade: number;
    reason: string | null;
    round_id: string;
    round_name: string;
    query_id: string;
    query_text: string;
    product_title: string | null;
    created_at: string;
  }

  async function fetchJudgments(
    cookie: string,
    qs: string = "",
  ): Promise<{ status: number; body: { judgments: JudgmentRow[]; total: number } }> {
    const res = await SELF.fetch(`${BASE}/api/projects/${jProject}/judgments${qs}`, {
      headers: { cookie },
    });
    return {
      status: res.status,
      body: (await res.json()) as { judgments: JudgmentRow[]; total: number },
    };
  }

  beforeAll(async () => {
    jProject = await makeProject("perf-judgments");
    const jQuery = await makeQuery(jProject, "无线耳机");
    jRound1 = await makeRound(jProject, "J Round 1", "done");
    jRound2 = await makeRound(jProject, "J Round 2", "rating");
    const pairA = await makePair(jProject, jRound1, jQuery, "jp-a", 1, "finalized");
    const pairB = await makePair(jProject, jRound2, jQuery, "jp-b", 1, "rating");

    jRitaId = (await makeUser("j-rita@perf.example.com", "rater", tenantId)).userId;
    jRobId = (await makeUser("j-rob@perf.example.com", "rater", tenantId)).userId;
    jArbId = (await makeUser("j-arb@perf.example.com", "arbitrator", tenantId)).userId;
    jRaterCookie = (await makeUser("j-rater@perf.example.com", "rater", tenantId)).cookie;
    jPmCookie = (await makeUser("j-pm@perf.example.com", "project_manager", tenantId)).cookie;

    jLlmId = crypto.randomUUID();
    await db.insert(llmConfigs).values({
      id: jLlmId,
      projectId: jProject,
      name: "gamma-judge",
      provider: "openai_compatible",
      endpoint: "https://llm.example.com",
      model: "gpt-4o-mini",
      promptTemplate: "tpl",
    });

    await addVote(pairA, "human", 3, { judgeId: jRitaId, createdAt: t1 });
    await addVote(pairA, "llm", 4, { llmConfigId: jLlmId, createdAt: t2 });
    await addVote(pairB, "arbitration", 2, { judgeId: jArbId, createdAt: t3 });
    await addVote(pairB, "human", 1, { judgeId: jRobId, createdAt: t4 });
  });

  it("returns 403 for raters", async () => {
    const { status } = await fetchJudgments(jRaterCookie);
    expect(status).toBe(403);
  });

  it("returns 404 for another tenant's project", async () => {
    const res = await SELF.fetch(`${BASE}/api/projects/${jProject}/judgments`, {
      headers: { cookie: outsiderCookie },
    });
    expect(res.status).toBe(404);
  });

  it("lists judgments with join fields, newest first, with total", async () => {
    const { status, body } = await fetchJudgments(jPmCookie);
    expect(status).toBe(200);
    expect(body.total).toBe(4);
    expect(body.judgments.map((j) => j.created_at)).toEqual([
      t4.toISOString(),
      t3.toISOString(),
      t2.toISOString(),
      t1.toISOString(),
    ]);

    const oldest = body.judgments[3];
    expect(oldest).toMatchObject({
      judge_name: "j-rita@perf.example.com",
      source: "human",
      grade: 3,
      round_id: jRound1,
      round_name: "J Round 1",
      query_text: "无线耳机",
      product_title: "Product jp-a",
    });
  });

  it("filters by user_id and round_id", async () => {
    const byUser = await fetchJudgments(jPmCookie, `?user_id=${jRitaId}`);
    expect(byUser.body.total).toBe(1);
    expect(byUser.body.judgments[0].judge_name).toBe("j-rita@perf.example.com");

    const byRound = await fetchJudgments(jPmCookie, `?round_id=${jRound2}`);
    expect(byRound.body.total).toBe(2);
    expect(byRound.body.judgments.every((j) => j.round_id === jRound2)).toBe(true);
  });

  it("resolves llm votes to the config name", async () => {
    const { body } = await fetchJudgments(jPmCookie, `?round_id=${jRound1}`);
    const llmRow = body.judgments.find((j) => j.source === "llm")!;
    expect(llmRow.judge_name).toBe("gamma-judge");
  });

  it("supports source, grade, search query, query_id, and judgments.csv export", async () => {
    const bySource = await fetchJudgments(jPmCookie, "?source=arbitration&grade=2");
    expect(bySource.body.total).toBe(1);
    expect(bySource.body.judgments[0].query_id).toBeTruthy();

    const byHuman = await fetchJudgments(jPmCookie, "?source=human&grade=1");
    expect(byHuman.body.total).toBe(1);

    const bySearch = await fetchJudgments(jPmCookie, "?q=无线耳机");
    expect(bySearch.body.total).toBe(4);

    const csvRes = await SELF.fetch(
      `${BASE}/api/projects/${jProject}/judgments.csv?source=human`,
      { headers: { cookie: jPmCookie } },
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await csvRes.text();
    expect(csvText).toContain("created_at,judge_name");
    expect(csvText).toContain("无线耳机");
  });

  it("returns counts on performance report when include_counts=1", async () => {
    const res = await SELF.fetch(
      `${BASE}/api/projects/${projectId}/performance?include_counts=1`,
      { headers: { cookie: pmCookie } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      raters: Array<{ user_id: string; counts?: { agreement: { num: number; den: number } } }>;
    };
    const raterA = body.raters.find((r) => r.user_id === raterAId);
    expect(raterA?.counts?.agreement).toEqual({ num: 4, den: 9 });
  });
});
