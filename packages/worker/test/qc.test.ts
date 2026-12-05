/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  assignments,
  auditLogs,
  evalRounds,
  goldenResults,
  goldenTasks,
  judgments,
  llmCascadeRoutings,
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
import { cohensKappa } from "@queryjudge/core/judging/kappa";
import { qualifyRater } from "./helpers";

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

/** Exact-second time base so created_at round-trips (unixepoch seconds)
 * are assertion-safe. */
const T0 = Date.UTC(2026, 10, 20, 12, 0, 0);
const at = (hours: number): Date => new Date(T0 + hours * 3_600_000);

let db: DrizzleDb;
let tenantId = "";

let mainRoundId = "";
let emptyRoundId = "";
let smallRoundId = "";
let lenientRoundId = "";

let pmCookie = "";
let adminCookie = "";
let raterCookie = "";
let arbitratorCookie = "";
let outsiderCookie = ""; // PM of another tenant

let raterAId = "";
let raterBId = "";
let raterCId = "";
let suspendedId = "";
let windowUserId = "";
let consecutiveUserId = "";

async function makeUser(
  email: string,
  name: string,
  role: MembershipRole,
  forTenant: string,
): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name,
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

async function makeProject(
  name: string,
  qcConfig: Record<string, unknown> = {},
): Promise<{ projectId: string; queryId: string }> {
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({
    id: projectId,
    tenantId,
    name,
    qcConfig: JSON.stringify(qcConfig),
  });
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: `query-${name}`,
    hash: `hash-${projectId}`,
  });
  return { projectId, queryId };
}

async function makeRound(
  projectId: string,
  name: string,
  createdAt: Date,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id,
    projectId,
    name,
    status: "rating",
    createdAt,
  });
  return id;
}

async function makePair(
  projectId: string,
  roundId: string,
  queryId: string,
  productId: string,
  rank: number,
): Promise<string> {
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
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
    status: "rating",
  });
  return pairId;
}

/** Writes one judgment together with its assignment. kind/source default to
 * the initial double-rating path; pass overrides to build resample rows.
 * seq mirrors the dispatch order (first rater 1, second rater 2). */
async function addJudgment(
  pairId: string,
  userId: string,
  grade: number,
  opts: {
    kind?: "initial" | "resample";
    source?: "human" | "resample";
    seq?: number;
  } = {},
): Promise<void> {
  const assignmentId = crypto.randomUUID();
  await db.insert(assignments).values({
    id: assignmentId,
    pairId,
    userId,
    kind: opts.kind ?? "initial",
    seq: opts.seq ?? 1,
    status: "submitted",
  });
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    assignmentId,
    source: opts.source ?? "human",
    grade,
    judgeId: userId,
  });
}

/** A round whose pairs are all double-judged by raterA/raterB with the
 * given grade combinations. */
async function makeScoredRound(
  projectId: string,
  queryId: string,
  name: string,
  specs: Array<[number, number]>,
): Promise<string> {
  const roundId = await makeRound(projectId, name, at(0));
  let rank = 1;
  for (const [a, b] of specs) {
    const pairId = await makePair(projectId, roundId, queryId, `${name}-p${rank}`, rank);
    await addJudgment(pairId, raterAId, a, { seq: 1 });
    await addJudgment(pairId, raterBId, b, { seq: 2 });
    rank++;
  }
  return roundId;
}

async function makeGoldenTask(
  projectId: string,
  queryId: string,
  productId: string,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id,
    projectId,
    queryId,
    productId,
    grade: 3,
    rationale: `rationale-${id}`,
  });
  return id;
}

async function addGoldenResult(
  goldenTaskId: string,
  userId: string,
  correct: 0 | 1,
  context: "exam" | "in_task",
  createdAt: Date,
  roundId: string | null = null,
): Promise<void> {
  let assignmentId: string | null = null;
  if (roundId !== null) {
    assignmentId = crypto.randomUUID();
    await db.insert(assignments).values({
      id: assignmentId,
      pairId: null,
      userId,
      kind: "golden",
      seq: 1,
      status: "submitted",
      goldenTaskId,
      roundId,
    });
  }
  await db.insert(goldenResults).values({
    id: crypto.randomUUID(),
    goldenTaskId,
    userId,
    assignmentId,
    grade: 3,
    correct,
    context,
    createdAt,
  });
}

function fetchQc(roundId: string, cookie?: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${roundId}/qc`, {
    headers: cookie ? { cookie } : {},
  });
}

async function makeProjectRater(projectId: string, email: string) {
  const user = await makeUser(email, email, "rater", tenantId);
  await qualifyRater(db, projectId, user.userId);
  return user;
}

async function serveAndSubmitGolden(
  projectId: string,
  cookie: string,
): Promise<string> {
  const next = await SELF.fetch(`${BASE}/api/projects/${projectId}/tasks/next`, {
    headers: { cookie },
  });
  expect(next.status).toBe(200);
  const body = await next.json<{ task: { assignment_id: string } | null }>();
  expect(body.task).not.toBeNull();
  const assignmentId = body.task!.assignment_id;
  const submitted = await SELF.fetch(`${BASE}/api/tasks/${assignmentId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify({ grade: 3 }),
  });
  expect(submitted.status).toBe(200);
  expect(await submitted.json()).toEqual({ result: "recorded" });
  return assignmentId;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "QC Tenant" });
  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "QC Other" });

  pmCookie = (await makeUser("pm@example.com", "Pat PM", "project_manager", tenantId)).cookie;
  adminCookie = (await makeUser("admin@example.com", "Ada Admin", "tenant_admin", tenantId)).cookie;
  raterCookie = (await makeUser("rater@example.com", "Ray Rater", "rater", tenantId)).cookie;
  arbitratorCookie = (await makeUser("arb@example.com", "Ari Arbitrator", "arbitrator", tenantId)).cookie;
  outsiderCookie = (await makeUser("outsider@example.com", "Olive Outsider", "project_manager", otherTenantId)).cookie;

  raterAId = (await makeUser("rater-a@example.com", "Rater A", "rater", tenantId)).userId;
  raterBId = (await makeUser("rater-b@example.com", "Rater B", "rater", tenantId)).userId;
  raterCId = (await makeUser("rater-c@example.com", "Rater C", "rater", tenantId)).userId;

  // --- Main project: full QC payload -------------------------------------
  // alert-action breaker: consecutiveWrong 2, windowSize 5, minAccuracy 0.6;
  // kappaThreshold defaults to 0.6.
  const main = await makeProject("qc-main", {
    breaker: { consecutiveWrong: 2, windowSize: 5, minAccuracy: 0.6, action: "alert" },
  });

  // Five double-judged pairs: 3 agree, 2 disagree.
  //   A: 1 2 1 2 3   B: 2 1 1 2 3
  //   po = 3/5 = 0.6; marginals both sides: 1→2, 2→2, 3→1
  //   pe = 0.16 + 0.16 + 0.04 = 0.36; kappa = 0.24/0.64 = 0.375 (< 0.6).
  mainRoundId = await makeScoredRound(main.projectId, main.queryId, "main", [
    [1, 2],
    [2, 1],
    [1, 1],
    [2, 2],
    [3, 3],
  ]);
  // A single human judgment: not double-judged, never counted.
  const solo = await makePair(main.projectId, mainRoundId, main.queryId, "main-solo", 6);
  await addJudgment(solo, raterAId, 3);
  // One initial human judgment + one human-source judgment hanging on a
  // kind='resample' assignment: the kind filter must exclude the pair.
  const mixed = await makePair(main.projectId, mainRoundId, main.queryId, "main-mixed", 7);
  await addJudgment(mixed, raterAId, 2);
  await addJudgment(mixed, raterCId, 2, { kind: "resample" });

  // Golden results. Only rows linked to a mainRoundId assignment count in
  // that round's report; timestamps no longer determine attribution.
  const gOld = await makeGoldenTask(main.projectId, main.queryId, "g-old");
  await addGoldenResult(gOld, raterAId, 1, "in_task", at(-24)); // before the round: excluded
  const g1 = await makeGoldenTask(main.projectId, main.queryId, "g1");
  await addGoldenResult(g1, raterAId, 1, "in_task", at(1), mainRoundId);
  const g2 = await makeGoldenTask(main.projectId, main.queryId, "g2");
  await addGoldenResult(g2, raterBId, 0, "in_task", at(2), mainRoundId);
  const g3 = await makeGoldenTask(main.projectId, main.queryId, "g3");
  await addGoldenResult(g3, raterAId, 1, "in_task", at(3), mainRoundId);
  const gExam = await makeGoldenTask(main.projectId, main.queryId, "g-exam");
  await addGoldenResult(gExam, raterAId, 1, "exam", at(4)); // exam context: excluded
  const other = await makeProject("qc-other-project");
  const gOther = await makeGoldenTask(other.projectId, other.queryId, "g-other");
  await addGoldenResult(gOther, raterAId, 0, "in_task", at(5)); // other project: excluded

  // Suspended rater: two consecutive wrong in_task answers at at(5)/at(6).
  const suspended = await makeUser("suspended@example.com", "Suspended Sam", "rater", tenantId);
  suspendedId = suspended.userId;
  await db.insert(raterQualifications).values({
    id: crypto.randomUUID(),
    projectId: main.projectId,
    userId: suspendedId,
    status: "suspended",
    suspendedAt: at(6),
    suspendReason: "consecutive",
  });
  const gS = await makeGoldenTask(main.projectId, main.queryId, "g-s");
  await addGoldenResult(gS, suspendedId, 0, "in_task", at(5), mainRoundId);
  await addGoldenResult(gS, suspendedId, 0, "in_task", at(6), mainRoundId);

  // Alert (not suspended): two consecutive wrong at at(7)/at(8).
  const consecutive = await makeUser("consecutive@example.com", "Cora Consecutive", "rater", tenantId);
  consecutiveUserId = consecutive.userId;
  const gC = await makeGoldenTask(main.projectId, main.queryId, "g-c");
  await addGoldenResult(gC, consecutiveUserId, 0, "in_task", at(7), mainRoundId);
  await addGoldenResult(gC, consecutiveUserId, 0, "in_task", at(8), mainRoundId);

  // Window trigger: 5 results, 2 correct (0.4 < 0.6), latest two not both
  // wrong, so only the window rule fires — at the 5th result, at(13).
  const windowUser = await makeUser("window@example.com", "Wendy Window", "rater", tenantId);
  windowUserId = windowUser.userId;
  const gW = await makeGoldenTask(main.projectId, main.queryId, "g-w");
  const pattern: Array<0 | 1> = [0, 1, 0, 1, 0];
  for (let i = 0; i < pattern.length; i++) {
    await addGoldenResult(gW, windowUserId, pattern[i], "in_task", at(9 + i), mainRoundId);
  }

  // Clean rater: correct answers only, never alerts.
  const clean = await makeUser("clean@example.com", "Clara Clean", "rater", tenantId);
  const gClean = await makeGoldenTask(main.projectId, main.queryId, "g-clean");
  await addGoldenResult(gClean, clean.userId, 1, "in_task", at(14), mainRoundId);
  await addGoldenResult(gClean, clean.userId, 1, "in_task", at(15), mainRoundId);

  // mainRoundId-attributed in_task served/correct tally:
  //   g1(1) g2(0) g3(1) gS(0,0) gC(0,0) gW(0,1,0,1,0) gClean(1,1)
  //   served = 14, correct = 6, accuracy = 6/14 = 3/7.

  // --- Empty project: zero-state payload ----------------------------------
  const empty = await makeProject("qc-empty");
  emptyRoundId = await makeRound(empty.projectId, "empty", at(0));

  // --- Small sample: 4 agreeing pairs → kappa null (< 5) ------------------
  const small = await makeProject("qc-small");
  smallRoundId = await makeScoredRound(small.projectId, small.queryId, "small", [
    [2, 2],
    [2, 2],
    [2, 2],
    [2, 2],
  ]);

  // --- Lenient threshold: same grades as main but kappaThreshold 0.3 ------
  const lenient = await makeProject("qc-lenient", { kappaThreshold: 0.3 });
  lenientRoundId = await makeScoredRound(lenient.projectId, lenient.queryId, "lenient", [
    [1, 2],
    [2, 1],
    [1, 1],
    [2, 2],
    [3, 3],
  ]);
});

describe("cohensKappa", () => {
  it("returns 1 for perfect agreement on mixed grades", () => {
    // po = 1; pe = (3/5)^2 + (2/5)^2 = 0.52 → kappa = (1 - 0.52) / 0.48 = 1.
    const pairs: Array<[number, number]> = [
      [1, 1],
      [2, 2],
      [3, 3],
      [1, 1],
      [2, 2],
    ];
    expect(cohensKappa(pairs)).toBe(1);
  });

  it("matches the hand-computed value for a known mixed sample", () => {
    // po = 7/10 = 0.7
    // A marginals: 1→3, 2→3, 3→3, 4→1; B marginals: 1→2, 2→3, 3→3, 4→2
    // pe = 0.06 + 0.09 + 0.09 + 0.02 = 0.26
    // kappa = 0.44 / 0.74 = 0.594594…
    const pairs: Array<[number, number]> = [
      [1, 1],
      [1, 1],
      [1, 2],
      [2, 2],
      [2, 2],
      [2, 3],
      [3, 3],
      [3, 3],
      [3, 4],
      [4, 4],
    ];
    expect(cohensKappa(pairs)).toBeCloseTo(0.5946, 4);
  });

  it("returns null with fewer than 5 pairs", () => {
    expect(cohensKappa([])).toBeNull();
    expect(
      cohensKappa([
        [1, 1],
        [2, 2],
        [3, 3],
        [1, 1],
      ]),
    ).toBeNull();
  });

  it("returns null when pe = 1 (both raters use a single grade)", () => {
    const pairs: Array<[number, number]> = [
      [2, 2],
      [2, 2],
      [2, 2],
      [2, 2],
      [2, 2],
    ];
    expect(cohensKappa(pairs)).toBeNull();
  });
});

describe("GET /api/rounds/:id/qc", () => {
  it("returns the full QC payload for a PM", async () => {
    const res = await fetchQc(mainRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();

    expect(Object.keys(body).sort()).toEqual(
      [
        "totalJudged",
        "agreed",
        "agreementRate",
        "kappa",
        "kappaThresholdBreached",
        "golden",
        "suspendedRaters",
        "alerts",
        "llm",
        "llmBreakerEvents",
        "cascade",
      ].sort(),
    );

    expect(body.totalJudged).toBe(5);
    expect(body.agreed).toBe(3);
    expect(body.agreementRate).toBe(0.6);
    expect(body.kappa as number).toBeCloseTo(0.375, 4);
    expect(body.kappaThresholdBreached).toBe(true);
    expect(body.llm).toBeNull();
    expect(body.llmBreakerEvents).toEqual([]);
    expect(body.cascade).toBeNull();

    expect(body.golden).toEqual({
      served: 14,
      correct: 6,
      accuracy: expect.any(Number),
    });
    expect((body.golden as { accuracy: number }).accuracy).toBeCloseTo(3 / 7, 10);

    expect(body.suspendedRaters).toEqual([
      { user_id: suspendedId, name: "Suspended Sam", reason: "consecutive" },
    ]);

    expect(body.alerts).toEqual([
      { user_id: suspendedId, reason: "consecutive", at: at(6).toISOString() },
      { user_id: consecutiveUserId, reason: "consecutive", at: at(8).toISOString() },
      { user_id: windowUserId, reason: "window", at: at(13).toISOString() },
    ]);
  });

  it("allows tenant_admin", async () => {
    const res = await fetchQc(mainRoundId, adminCookie);
    expect(res.status).toBe(200);
  });

  it("rejects raters and arbitrators with 403", async () => {
    for (const cookie of [raterCookie, arbitratorCookie]) {
      const res = await fetchQc(mainRoundId, cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
    }
  });

  it("returns 404 for a cross-tenant PM", async () => {
    const res = await fetchQc(mainRoundId, outsiderCookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("returns zero-state values for a round with no data", async () => {
    const res = await fetchQc(emptyRoundId, pmCookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      totalJudged: 0,
      agreed: 0,
      agreementRate: null,
      kappa: null,
      kappaThresholdBreached: false,
      golden: { served: 0, correct: 0, accuracy: null },
      suspendedRaters: [],
      alerts: [],
      llm: null,
      llmBreakerEvents: [],
      cascade: null,
    });
  });

  it("returns kappa null with fewer than 5 double-judged pairs", async () => {
    const res = await fetchQc(smallRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body.totalJudged).toBe(4);
    expect(body.agreed).toBe(4);
    expect(body.agreementRate).toBe(1);
    expect(body.kappa).toBeNull();
    expect(body.kappaThresholdBreached).toBe(false);
  });

  it("reads kappaThreshold from the project qc_config", async () => {
    const res = await fetchQc(lenientRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body.kappa as number).toBeCloseTo(0.375, 4);
    expect(body.kappaThresholdBreached).toBe(false);
  });

  it("attributes golden answers from consecutive rounds to their own round", async () => {
    const ctx = await makeProject("qc-round-attribution", { goldenMixRatio: 1 });
    const firstRound = await makeRound(ctx.projectId, "attribution-1", at(0));
    const firstPair = await makePair(
      ctx.projectId,
      firstRound,
      ctx.queryId,
      "attribute-p1",
      1,
    );
    await makeGoldenTask(ctx.projectId, ctx.queryId, "attribute-g1");
    await makeGoldenTask(ctx.projectId, ctx.queryId, "attribute-g2");
    const rater = await makeProjectRater(ctx.projectId, "attribute-rater@example.com");

    await serveAndSubmitGolden(ctx.projectId, rater.cookie);
    // Ordinary work in round 1 has advanced, so the next ordinary dispatch
    // candidate (and therefore the next golden attribution) is round 2.
    await db.update(pairs).set({ status: "finalized" }).where(eq(pairs.id, firstPair));
    const secondRound = await makeRound(ctx.projectId, "attribution-2", at(2));
    await makePair(ctx.projectId, secondRound, ctx.queryId, "attribute-p2", 1);
    await serveAndSubmitGolden(ctx.projectId, rater.cookie);

    const first = await fetchQc(firstRound, pmCookie);
    const second = await fetchQc(secondRound, pmCookie);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await first.json<Record<string, unknown>>()).golden).toEqual({
      served: 1,
      correct: 1,
      accuracy: 1,
    });
    expect((await second.json<Record<string, unknown>>()).golden).toEqual({
      served: 1,
      correct: 1,
      accuracy: 1,
    });
  });

  it("does not change a done round's golden report when work continues in the next round", async () => {
    const ctx = await makeProject("qc-done-round-isolation", { goldenMixRatio: 1 });
    const doneRound = await makeRound(ctx.projectId, "done-round", at(0));
    await makePair(ctx.projectId, doneRound, ctx.queryId, "done-p1", 1);
    await makeGoldenTask(ctx.projectId, ctx.queryId, "done-g1");
    await makeGoldenTask(ctx.projectId, ctx.queryId, "done-g2");
    const rater = await makeProjectRater(ctx.projectId, "done-rater@example.com");

    await serveAndSubmitGolden(ctx.projectId, rater.cookie);
    const beforeRes = await fetchQc(doneRound, pmCookie);
    const before = (await beforeRes.json<Record<string, unknown>>()).golden;
    expect(before).toEqual({ served: 1, correct: 1, accuracy: 1 });

    await db.update(evalRounds).set({ status: "done" }).where(eq(evalRounds.id, doneRound));
    const nextRound = await makeRound(ctx.projectId, "next-round", at(2));
    await makePair(ctx.projectId, nextRound, ctx.queryId, "done-p2", 1);
    await serveAndSubmitGolden(ctx.projectId, rater.cookie);

    const afterRes = await fetchQc(doneRound, pmCookie);
    expect((await afterRes.json<Record<string, unknown>>()).golden).toEqual(before);
    const nextRes = await fetchQc(nextRound, pmCookie);
    expect((await nextRes.json<Record<string, unknown>>()).golden).toEqual({
      served: 1,
      correct: 1,
      accuracy: 1,
    });
  });

  it("keeps golden work without a rating round out of every round report", async () => {
    const ctx = await makeProject("qc-unattributed-golden", { goldenMixRatio: 1 });
    const draftRound = await makeRound(ctx.projectId, "draft-only", at(0));
    await db.update(evalRounds).set({ status: "draft" }).where(eq(evalRounds.id, draftRound));
    await makeGoldenTask(ctx.projectId, ctx.queryId, "unattributed-g1");
    const rater = await makeProjectRater(ctx.projectId, "unattributed-rater@example.com");

    const assignmentId = await serveAndSubmitGolden(ctx.projectId, rater.cookie);
    const assignmentRows = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, assignmentId));
    expect(assignmentRows[0].roundId).toBeNull();

    const res = await fetchQc(draftRound, pmCookie);
    expect(res.status).toBe(200);
    expect((await res.json<Record<string, unknown>>()).golden).toEqual({
      served: 0,
      correct: 0,
      accuracy: null,
    });
  });
});

// ---------------------------------------------------------------------------
// M9: LLM-LLM agreement and cascade single/two-vote counts
// ---------------------------------------------------------------------------

async function addLlmVote(
  pairId: string,
  grade: number,
  createdAt: Date,
): Promise<void> {
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    assignmentId: null,
    source: "llm",
    grade,
    confidence: 0.5,
    judgeId: null,
    llmConfigId: null,
    createdAt,
  });
}

async function setRoundJudging(
  roundId: string,
  mode: "human" | "human_llm" | "llm_panel" | "llm_cascade",
  llmConfigIds: string[] = [],
): Promise<void> {
  await db
    .update(evalRounds)
    .set({ config: JSON.stringify({ judging: { mode, llm_config_ids: llmConfigIds } }) })
    .where(eq(evalRounds.id, roundId));
}

async function addCascadeRouting(
  pairId: string,
  roundId: string,
  decision: "finalize_single" | "escalate",
  note: string | null = null,
): Promise<void> {
  await db.insert(llmCascadeRoutings).values({
    id: crypto.randomUUID(),
    pairId,
    roundId,
    decision,
    triggers: JSON.stringify([]),
    secondaryJobId: decision === "escalate" ? crypto.randomUUID() : null,
    note,
  });
}

describe("GET /api/rounds/:id/qc — LLM and cascade extensions", () => {
  it("reports LLM-LLM agreement and kappa for an llm_panel round", async () => {
    const ctx = await makeProject("qc-llm-panel");
    const roundId = await makeRound(ctx.projectId, "llm-panel", at(0));
    await setRoundJudging(roundId, "llm_panel", ["judge"]);

    const specs: Array<[number, number]> = [
      [1, 2],
      [2, 1],
      [1, 1],
      [2, 2],
      [3, 3],
    ];
    let rank = 1;
    for (const [a, b] of specs) {
      const pairId = await makePair(
        ctx.projectId,
        roundId,
        ctx.queryId,
        `llm-panel-p${rank}`,
        rank,
      );
      await addLlmVote(pairId, a, at(rank));
      await addLlmVote(pairId, b, at(rank + 1));
      rank++;
    }

    const res = await fetchQc(roundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();

    // Existing human-only metrics stay untouched.
    expect(body.totalJudged).toBe(0);
    expect(body.agreed).toBe(0);
    expect(body.agreementRate).toBeNull();
    expect(body.kappa).toBeNull();
    expect(body.cascade).toBeNull();

    expect(body.llm).toEqual({
      pairs: 5,
      agreementRate: 0.6,
      kappa: expect.any(Number),
    });
    expect((body.llm as { kappa: number }).kappa).toBeCloseTo(0.375, 4);
  });

  it("reports cascade single/two-vote counts and LLM metrics on a cascade round", async () => {
    const ctx = await makeProject("qc-cascade-counts");
    const roundId = await makeRound(ctx.projectId, "cascade-counts", at(0));
    await setRoundJudging(roundId, "llm_cascade", ["primary", "secondary"]);

    const single1 = await makePair(
      ctx.projectId,
      roundId,
      ctx.queryId,
      "cascade-s1",
      1,
    );
    await addCascadeRouting(single1, roundId, "finalize_single");
    await addLlmVote(single1, 1, at(1));

    const single2 = await makePair(
      ctx.projectId,
      roundId,
      ctx.queryId,
      "cascade-s2",
      2,
    );
    await addCascadeRouting(single2, roundId, "finalize_single");

    const escalated = await makePair(
      ctx.projectId,
      roundId,
      ctx.queryId,
      "cascade-e1",
      3,
    );
    await addCascadeRouting(escalated, roundId, "escalate");
    await addLlmVote(escalated, 2, at(2));
    await addLlmVote(escalated, 2, at(3));

    const unavailable = await makePair(
      ctx.projectId,
      roundId,
      ctx.queryId,
      "cascade-u1",
      4,
    );
    await addCascadeRouting(
      unavailable,
      roundId,
      "finalize_single",
      "secondary_unavailable",
    );

    const res = await fetchQc(roundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();

    expect(body.totalJudged).toBe(0);
    expect(body.cascade).toEqual({ singleVote: 3, twoVote: 1 });
    expect(body.llm).toEqual({
      pairs: 1,
      agreementRate: 1,
      kappa: null,
    });
  });

  it("returns the latest 20 project LLM breaker alert and suspend events", async () => {
    const ctx = await makeProject("qc-llm-breaker-events");
    const roundId = await makeRound(ctx.projectId, "llm-breaker-events", at(0));
    for (let i = 0; i < 25; i++) {
      await db.insert(auditLogs).values({
        id: `llm-event-${i}`,
        tenantId,
        projectId: ctx.projectId,
        action: i % 2 === 0 ? "llm_breaker.alert" : "llm_breaker.suspend",
        entity: "llm_config",
        entityId: `config-${i}`,
        detail: JSON.stringify({ overturned: i, total: 25 }),
        createdAt: at(i + 1),
      });
    }
    await db.insert(auditLogs).values({
      id: "unrelated-action",
      tenantId,
      projectId: ctx.projectId,
      action: "export.project",
      entity: "project",
      createdAt: at(100),
    });
    const other = await makeProject("qc-llm-breaker-other");
    await db.insert(auditLogs).values({
      id: "other-project-event",
      tenantId,
      projectId: other.projectId,
      action: "llm_breaker.alert",
      entity: "llm_config",
      entityId: "other-config",
      createdAt: at(101),
    });

    const res = await fetchQc(roundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<{
      llmBreakerEvents: Array<Record<string, unknown>>;
    }>();
    expect(body.llmBreakerEvents).toHaveLength(20);
    expect(body.llmBreakerEvents[0]).toMatchObject({
      id: "llm-event-24",
      config_id: "config-24",
      action: "alert",
      at: at(25).toISOString(),
      overturned: 24,
      total: 25,
    });
    expect(body.llmBreakerEvents[19]).toMatchObject({
      id: "llm-event-5",
      config_id: "config-5",
      action: "suspend",
    });
    expect(body.llmBreakerEvents.map((event) => event.id)).not.toContain(
      "other-project-event",
    );
  });

  it("keeps both new fields null for a human round", async () => {
    const res = await fetchQc(mainRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body.llm).toBeNull();
    expect(body.llmBreakerEvents).toEqual([]);
    expect(body.cascade).toBeNull();
  });
});
