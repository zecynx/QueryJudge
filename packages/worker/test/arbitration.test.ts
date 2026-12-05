/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldLabels,
  judgments,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";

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
let projectId = "";
let queryId = "";
let otherProjectId = "";

// Default project context; tests that rely on GET-next serving a specific
// pair use an isolated project so pairs from earlier tests can't leak in.
interface ProjectCtx {
  projectId: string;
  queryId: string;
}
const main: ProjectCtx = { projectId: "", queryId: "" };

async function makeProject(name: string): Promise<ProjectCtx> {
  const pid = crypto.randomUUID();
  await db.insert(projects).values({ id: pid, tenantId, name });
  const qid = crypto.randomUUID();
  await db
    .insert(queries)
    .values({ id: qid, projectId: pid, text: `query-${name}`, hash: `hash-${name}` });
  return { projectId: pid, queryId: qid };
}

let userIdA = "";
let userIdB = "";
let arbId = "";
let selfId = ""; // rater + arbitrator: can judge AND arbitrate
const cookies: Record<string, string> = {};
let outsiderCookie = "";

function collectKeys(value: unknown, into: Set<string>): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    into.add(key);
    collectKeys(nested, into);
  }
}

async function makeUser(email: string, forTenant: string, roles: MembershipRole[]) {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name: email,
    passwordHash: "unused",
  });
  for (const role of roles) {
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId,
      tenantId: forTenant,
      role,
    });
  }
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  cookies[userId] = `re_session=${token}`;
  return { userId, cookie: cookies[userId] };
}

/**
 * Creates a rating round (or reuses `existingRoundId`) with one snapshot +
 * pair for the given product, plus 'assigned' assignments for the two
 * judges. Pairs are created directly so each scenario is independent of
 * global dispatch order.
 */
async function makePair(
  productId: string,
  existingRoundId?: string,
  judges: [string, string] = [userIdA, userIdB],
  ctx: ProjectCtx = main,
) {
  const roundId = existingRoundId ?? crypto.randomUUID();
  if (!existingRoundId) {
    await db.insert(evalRounds).values({
      id: roundId,
      projectId: ctx.projectId,
      name: `round-${productId}`,
      status: "rating",
    });
  }
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId: ctx.projectId,
    productId,
    title: `Product ${productId}`,
    fingerprint: `fp-${productId}`,
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId: ctx.queryId,
    productId,
    snapshotId,
    rank: 1,
  });
  const [j1, j2] = judges;
  const assignment1 = crypto.randomUUID();
  await db.insert(assignments).values({ id: assignment1, pairId, userId: j1, seq: 1 });
  const assignment2 = crypto.randomUUID();
  await db.insert(assignments).values({ id: assignment2, pairId, userId: j2, seq: 2 });
  return { roundId, pairId, assignment1, assignment2, judge1: j1, judge2: j2 };
}

function submit(cookie: string, assignmentId: string, body: unknown): Promise<Response> {
  return SELF.fetch(`${BASE}/api/tasks/${assignmentId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

/** Drives a pair into arbitration through the real dual-rating flow. */
async function disputePair(
  productId: string,
  existingRoundId?: string,
  judges: [string, string] = [userIdA, userIdB],
  ctx: ProjectCtx = main,
) {
  const made = await makePair(productId, existingRoundId, judges, ctx);
  const first = await submit(cookies[made.judge1], made.assignment1, { grade: 3 });
  expect(first.status).toBe(200);
  const second = await submit(cookies[made.judge2], made.assignment2, {
    grade: 1,
    reason: "not relevant",
  });
  expect(second.status).toBe(200);
  expect(await second.json()).toEqual({ result: "to_arbitration" });
  return made;
}

function nextCase(cookie: string, project: string = projectId): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${project}/arbitration/next`, {
    headers: { cookie },
  });
}

function arbitrate(cookie: string, pairId: string, body: unknown): Promise<Response> {
  return SELF.fetch(`${BASE}/api/arbitration/${pairId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

function getProgress(cookie: string, roundId: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${roundId}/progress`, { headers: { cookie } });
}

async function pairRow(pairId: string) {
  const rows = await db.select().from(pairs).where(eq(pairs.id, pairId));
  return rows[0];
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Arbitration Tenant" });
  projectId = crypto.randomUUID();
  await db
    .insert(projects)
    .values({ id: projectId, tenantId, name: "Arbitration Project" });
  queryId = crypto.randomUUID();
  await db
    .insert(queries)
    .values({ id: queryId, projectId, text: "coffee maker", hash: "hash-coffee-maker" });
  main.projectId = projectId;
  main.queryId = queryId;

  userIdA = (await makeUser("a@example.com", tenantId, ["rater"])).userId;
  userIdB = (await makeUser("b@example.com", tenantId, ["rater"])).userId;
  arbId = (await makeUser("arb@example.com", tenantId, ["arbitrator"])).userId;
  selfId = (await makeUser("self@example.com", tenantId, ["rater", "arbitrator"])).userId;

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherProjectId = crypto.randomUUID();
  await db
    .insert(projects)
    .values({ id: otherProjectId, tenantId: otherTenantId, name: "Other Project" });
  outsiderCookie = (await makeUser("outsider@example.com", otherTenantId, ["arbitrator"])).cookie;
});

describe("GET /api/projects/:id/arbitration/next", () => {
  it("returns 401 unauthenticated, 404 for unknown/cross-tenant project, 403 for a rater", async () => {
    const { pairId } = await disputePair("p-next-auth");

    const anon = await nextCase("");
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: "unauthorized" });

    const unknown = await nextCase(cookies[arbId], crypto.randomUUID());
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "not_found" });

    const crossTenant = await nextCase(outsiderCookie);
    expect(crossTenant.status).toBe(404);
    expect(await crossTenant.json()).toEqual({ error: "not_found" });

    const rater = await nextCase(cookies[userIdA]);
    expect(rater.status).toBe(403);
    expect(await rater.json()).toEqual({ error: "forbidden" });

    expect((await pairRow(pairId)).status).toBe("arbitration");
  });

  it("serves a blind case: judgments carry only A/B + grade + reason, shuffled per request (Review Focus 1/3)", async () => {
    const ctx = await makeProject("Blind Project");
    const { pairId } = await disputePair("p-blind", undefined, [userIdA, userIdB], ctx);

    const res = await nextCase(cookies[arbId], ctx.projectId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      case: {
        pair_id: string;
        query: { text: string };
        product: Record<string, unknown>;
        judgments: { label: string; grade: number; reason: string | null }[];
        grading: { levels: number };
      };
    };
    expect(body.case.pair_id).toBe(pairId);
    expect(body.case.query).toEqual({ text: "query-Blind Project" });
    expect(body.case.product).toEqual({
      title: "Product p-blind",
      category: null,
      image_url: null,
      price: null,
      attrs: null,
    });
    expect(body.case.grading).toEqual({ levels: 4 });

    // Two anonymous slots, A and B, no judge identity anywhere.
    expect(body.case.judgments).toHaveLength(2);
    expect(body.case.judgments.map((j) => j.label).sort()).toEqual(["A", "B"]);
    expect(body.case.judgments.map((j) => j.grade).sort()).toEqual([1, 3]);
    const reasons = body.case.judgments.map((j) => j.reason).sort();
    expect(reasons).toEqual([null, "not relevant"].sort());

    const keys = new Set<string>();
    collectKeys(body.case, keys);
    expect(keys).toEqual(
      new Set([
        "pair_id",
        "query",
        "text",
        "product",
        "title",
        "category",
        "image_url",
        "price",
        "attrs",
        "judgments",
        "label",
        "grade",
        "reason",
        "grading",
        "levels",
      ]),
    );
    for (const forbidden of [
      "judge_id",
      "judgeId",
      "assignment_id",
      "assignmentId",
      "user_id",
      "userId",
      "arbitrator_id",
      "arbitratorId",
    ]) {
      expect(keys.has(forbidden)).toBe(false);
    }

    // The A/B order is shuffled independently on every request (never
    // persisted). With only this pair in arbitration, every response carries
    // the same two judgments, so both orders must appear across repeated
    // requests. P(missing one order after 20 requests) ≈ 2 * (1/2)^20.
    const orders = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const again = await nextCase(cookies[arbId], ctx.projectId);
      expect(again.status).toBe(200);
      const againBody = (await again.json()) as typeof body;
      expect(againBody.case.pair_id).toBe(pairId);
      orders.add(againBody.case.judgments.map((j) => `${j.label}:${j.grade}`).join(","));
    }
    expect(orders.has("A:3,B:1")).toBe(true);
    expect(orders.has("A:1,B:3")).toBe(true);
  });

  it("includes LLM votes in the anonymous A/B ballots", async () => {
    const ctx = await makeProject("LLM Arbitration Project");
    const { pairId, assignment1 } = await makePair(
      "p-llm-arbitration",
      undefined,
      [userIdA, userIdB],
      ctx,
    );
    await db.insert(judgments).values({
      id: crypto.randomUUID(),
      pairId,
      assignmentId: assignment1,
      source: "human",
      grade: 1,
      reason: "human reason",
      judgeId: userIdA,
    });
    await db.insert(judgments).values({
      id: crypto.randomUUID(),
      pairId,
      source: "llm",
      grade: 3,
      reason: "llm reason",
      judgeId: null,
    });
    await db.update(pairs).set({ status: "arbitration" }).where(eq(pairs.id, pairId));

    const res = await nextCase(cookies[arbId], ctx.projectId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      case: {
        pair_id: string;
        judgments: { label: string; grade: number; reason: string | null }[];
      };
    };
    expect(body.case.pair_id).toBe(pairId);
    expect(body.case.judgments).toHaveLength(2);
    expect(body.case.judgments.map((j) => j.label).sort()).toEqual(["A", "B"]);
    expect(body.case.judgments.map((j) => j.grade).sort()).toEqual([1, 3]);
    expect(body.case.judgments.map((j) => j.reason).sort()).toEqual([
      "human reason",
      "llm reason",
    ]);

    const keys = new Set<string>();
    collectKeys(body.case, keys);
    expect(keys.has("source")).toBe(false);
    expect(keys.has("llmConfigId")).toBe(false);
    expect(keys.has("llm_config_id")).toBe(false);
  });

  it("limits arbitration ballots to the first two votes when defensive history has a third", async () => {
    const ctx = await makeProject("Third Ballot Project");
    const { pairId } = await disputePair(
      "p-third-ballot",
      undefined,
      [userIdA, userIdB],
      ctx,
    );
    await db.insert(judgments).values({
      id: crypto.randomUUID(),
      pairId,
      source: "llm",
      grade: 2,
      reason: "late third ballot",
      createdAt: new Date(Date.now() + 60_000),
    });

    const res = await nextCase(cookies[arbId], ctx.projectId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      case: { judgments: Array<{ grade: number; reason: string | null }> };
    };
    expect(body.case.judgments).toHaveLength(2);
    expect(body.case.judgments.map((j) => j.grade).sort()).toEqual([1, 3]);
    expect(body.case.judgments.some((j) => j.reason === "late third ballot")).toBe(
      false,
    );
  });

  it("returns { case: null } when nothing needs arbitration", async () => {
    const ctx = await makeProject("Quiet Project");
    const res = await nextCase(cookies[arbId], ctx.projectId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ case: null });
  });

  it("skips self-arbitration: a caller who judged a pair gets another case or null (Review Focus 3)", async () => {
    const ctx = await makeProject("Self-Arbitration Project");
    // self judged pair1 (with A). As the only arbitration pair, self must
    // see no case rather than their own dispute.
    const { roundId, pairId: pair1 } = await disputePair("p-self-1", undefined, [selfId, userIdA], ctx);
    const own = await nextCase(cookies[selfId], ctx.projectId);
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({ case: null });

    // A second dispute (judged by A and B) is servable to self.
    const { pairId: pair2 } = await disputePair("p-self-2", roundId, [userIdA, userIdB], ctx);
    const other = await nextCase(cookies[selfId], ctx.projectId);
    expect(other.status).toBe(200);
    const body = (await other.json()) as { case: { pair_id: string } | null };
    expect(body.case).not.toBeNull();
    expect(body.case!.pair_id).toBe(pair2);
    expect(body.case!.pair_id).not.toBe(pair1);

    // The dedicated arbitrator sees a case too (the first eligible pair).
    const arbView = await nextCase(cookies[arbId], ctx.projectId);
    expect(arbView.status).toBe(200);
    const arbBody = (await arbView.json()) as { case: { pair_id: string } | null };
    expect(arbBody.case).not.toBeNull();
  });
});

describe("POST /api/arbitration/:pairId/submit", () => {
  it("runs the full loop: dispute → arbitrate → gold label from arbitration → round done", async () => {
    const ctx = await makeProject("Loop Project");
    const { roundId, pairId, assignment1, assignment2 } = await disputePair(
      "p-loop",
      undefined,
      [userIdA, userIdB],
      ctx,
    );

    // Mid-flight progress: one pair sitting in arbitration.
    const mid = await getProgress(cookies[userIdA], roundId);
    expect(mid.status).toBe(200);
    expect(await mid.json()).toEqual({
      status: "arbitrating",
      project_id: ctx.projectId,
      total: 1,
      pending: 0,
      rating: 0,
      arbitration: 1,
      invalidated: 0,
      finalized: 0,
      percent: 0,
      reuse: {
        reused: 0,
        fresh_judged: 0,
        invalidated_pending: 0,
      },
      fetch: null,
    });

    const served = await nextCase(cookies[arbId], ctx.projectId);
    expect(served.status).toBe(200);

    const res = await arbitrate(cookies[arbId], pairId, { grade: 2, reason: "partially relevant" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "arbitrated" });

    // Arbitration record overrules exactly the two initial assignments.
    const arbRows = await db.select().from(arbitrations).where(eq(arbitrations.pairId, pairId));
    expect(arbRows).toHaveLength(1);
    expect(arbRows[0]).toMatchObject({
      pairId,
      arbitratorId: arbId,
      grade: 2,
      reason: "partially relevant",
    });
    expect(JSON.parse(arbRows[0].overruledAssignmentIds).sort()).toEqual(
      [assignment1, assignment2].sort(),
    );

    // The arbitration judgment is recorded with the arbitrator as judge.
    const arbJudgments = await db
      .select()
      .from(judgments)
      .where(and(eq(judgments.pairId, pairId), eq(judgments.source, "arbitration")));
    expect(arbJudgments).toHaveLength(1);
    expect(arbJudgments[0]).toMatchObject({ grade: 2, judgeId: arbId, reason: "partially relevant" });

    // Pair finalized with a gold label sourced from arbitration.
    expect((await pairRow(pairId)).status).toBe("finalized");
    const labels = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.projectId, ctx.projectId),
          eq(goldLabels.queryId, ctx.queryId),
          eq(goldLabels.productId, "p-loop"),
        ),
      );
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 2, version: 1, source: "arbitration", active: 1 });

    // The round's last pair is resolved: the round completes.
    const rounds = await db.select().from(evalRounds).where(eq(evalRounds.id, roundId));
    expect(rounds[0].status).toBe("done");

    const progress = await getProgress(cookies[userIdA], roundId);
    expect(await progress.json()).toEqual({
      status: "done",
      project_id: ctx.projectId,
      total: 1,
      pending: 0,
      rating: 0,
      arbitration: 0,
      invalidated: 0,
      finalized: 1,
      percent: 100,
      reuse: {
        reused: 0,
        fresh_judged: 1,
        invalidated_pending: 0,
      },
      fetch: null,
    });

    // No case left; resubmitting a finalized pair is a 409.
    const noCase = await nextCase(cookies[arbId], ctx.projectId);
    expect(noCase.status).toBe(200);
    expect(await noCase.json()).toEqual({ case: null });
    const again = await arbitrate(cookies[arbId], pairId, { grade: 2, reason: "duplicate" });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "not_arbitration" });
  });

  it("completes a round with mixed outcomes once the last arbitration is decided", async () => {
    const { roundId, pairId } = await disputePair("p-mixed-1");
    // Second pair in the same round agrees immediately.
    const agreed = await makePair("p-mixed-2", roundId);
    await submit(cookies[userIdA], agreed.assignment1, { grade: 3 });
    const second = await submit(cookies[userIdB], agreed.assignment2, { grade: 3 });
    expect(await second.json()).toEqual({ result: "agreed" });

    const mid = await getProgress(cookies[userIdA], roundId);
    expect(await mid.json()).toEqual({
      status: "arbitrating",
      project_id: projectId,
      total: 2,
      pending: 0,
      rating: 0,
      arbitration: 1,
      invalidated: 0,
      finalized: 1,
      percent: 50,
      reuse: {
        reused: 0,
        fresh_judged: 1,
        invalidated_pending: 0,
      },
      fetch: null,
    });

    const res = await arbitrate(cookies[arbId], pairId, { grade: 3, reason: "good match" });
    expect(res.status).toBe(200);

    const rounds = await db.select().from(evalRounds).where(eq(evalRounds.id, roundId));
    expect(rounds[0].status).toBe("done");
  });

  it("rejects unknown pairs, non-arbitration pairs, invalid grades, missing reasons, self-arbitration, and raters", async () => {
    const { pairId } = await disputePair("p-guard");

    const unknown = await arbitrate(cookies[arbId], crypto.randomUUID(), {
      grade: 2,
      reason: "x",
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "not_found" });

    const crossTenant = await arbitrate(outsiderCookie, pairId, { grade: 2, reason: "x" });
    expect(crossTenant.status).toBe(404);
    expect(await crossTenant.json()).toEqual({ error: "not_found" });

    const pending = await makePair("p-guard-pending");
    const notArb = await arbitrate(cookies[arbId], pending.pairId, { grade: 2, reason: "x" });
    expect(notArb.status).toBe(409);
    expect(await notArb.json()).toEqual({ error: "not_arbitration" });

    for (const body of [{ grade: 4, reason: "x" }, { grade: -1, reason: "x" }, { grade: 2.5, reason: "x" }, { grade: "2", reason: "x" }, {}]) {
      const bad = await arbitrate(cookies[arbId], pairId, body);
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ error: "invalid_grade" });
    }

    for (const body of [{ grade: 2 }, { grade: 2, reason: "   " }]) {
      const noReason = await arbitrate(cookies[arbId], pairId, body);
      expect(noReason.status).toBe(400);
      expect(await noReason.json()).toEqual({ error: "reason_required" });
    }

    // An initial judge may not arbitrate their own pair, even with the
    // arbitrator role.
    const own = await arbitrate(cookies[userIdA], pairId, { grade: 2, reason: "x" });
    expect(own.status).toBe(403);
    expect(await own.json()).toEqual({ error: "forbidden" });

    // A rater without the arbitrator role is rejected by the role gate.
    const rater = await arbitrate(cookies[userIdB], pairId, { grade: 2, reason: "x" });
    expect(rater.status).toBe(403);
    expect(await rater.json()).toEqual({ error: "forbidden" });

    // Every rejection left the pair untouched.
    expect((await pairRow(pairId)).status).toBe("arbitration");
    expect(await db.select().from(arbitrations).where(eq(arbitrations.pairId, pairId))).toHaveLength(0);
    const arbJudgments = await db
      .select()
      .from(judgments)
      .where(and(eq(judgments.pairId, pairId), eq(judgments.source, "arbitration")));
    expect(arbJudgments).toHaveLength(0);
  });

  it("rejects self-arbitration even when the caller holds the arbitrator role", async () => {
    const { pairId } = await disputePair("p-self-submit", undefined, [selfId, userIdB]);
    const res = await arbitrate(cookies[selfId], pairId, { grade: 2, reason: "x" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect((await pairRow(pairId)).status).toBe("arbitration");
  });

  it("serializes two concurrent arbitration submits into one active ruling and one idempotent 409", async () => {
    // M3 backlog: two arbitrators racing the same pair both passed the
    // status check and committed duplicate rulings. The partial unique index
    // on arbitrations.pair_id (active = 1) is the backstop: the second
    // batch is rejected and the endpoint answers the established duplicate
    // 409 instead of committing a second ruling.
    const ctx = await makeProject("Concurrent Arbitration Project");
    const { pairId } = await disputePair("p-concurrent-arb", undefined, [userIdA, userIdB], ctx);
    const arb2 = await makeUser("arb2@example.com", tenantId, ["arbitrator"]);

    const [res1, res2] = await Promise.all([
      arbitrate(cookies[arbId], pairId, { grade: 2, reason: "ruling one" }),
      arbitrate(arb2.cookie, pairId, { grade: 1, reason: "ruling two" }),
    ]);

    // One winner, one idempotent duplicate — never a 500, never two rulings.
    expect([res1.status, res2.status].sort()).toEqual([200, 409]);
    const loser = res1.status === 409 ? res1 : res2;
    expect(await loser.json()).toEqual({ error: "not_arbitration" });

    const rows = await db
      .select()
      .from(arbitrations)
      .where(eq(arbitrations.pairId, pairId));
    expect(rows).toHaveLength(1);
    expect(rows[0].active).toBe(1);
    // The losing batch rolled back atomically: no orphan arbitration judgment.
    const arbJudgments = await db
      .select()
      .from(judgments)
      .where(and(eq(judgments.pairId, pairId), eq(judgments.source, "arbitration")));
    expect(arbJudgments).toHaveLength(1);
    expect((await pairRow(pairId)).status).toBe("finalized");
  });
});

describe("GET /api/rounds/:id/progress", () => {
  it("returns 401 unauthenticated and 404 for unknown or cross-tenant rounds", async () => {
    const { roundId } = await makePair("p-prog-auth");

    const anon = await getProgress("", roundId);
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: "unauthorized" });

    const unknown = await getProgress(cookies[userIdA], crypto.randomUUID());
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "not_found" });

    const otherRoundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: otherRoundId,
      projectId: otherProjectId,
      name: "other-round",
      status: "rating",
    });
    const crossTenant = await getProgress(cookies[userIdA], otherRoundId);
    expect(crossTenant.status).toBe(404);
    expect(await crossTenant.json()).toEqual({ error: "not_found" });
  });

  it("counts pairs by status and reports an integer percent", async () => {
    const { roundId } = await makePair("p-prog-a");
    for (const [productId, status] of [
      ["p-prog-b", "rating"],
      ["p-prog-c", "arbitration"],
      ["p-prog-d", "finalized"],
    ] as const) {
      const snapshotId = crypto.randomUUID();
      await db.insert(productSnapshots).values({
        id: snapshotId,
        projectId,
        productId,
        title: `Product ${productId}`,
        fingerprint: `fp-${productId}`,
        roundId,
      });
      await db.insert(pairs).values({
        id: crypto.randomUUID(),
        roundId,
        queryId,
        productId,
        snapshotId,
        rank: 1,
        status,
      });
    }

    const res = await getProgress(cookies[userIdA], roundId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, number>;
    expect(body).toEqual({
      status: "rating",
      project_id: projectId,
      total: 4,
      pending: 1,
      rating: 1,
      arbitration: 1,
      invalidated: 0,
      finalized: 1,
      percent: 25,
      reuse: {
        reused: 0,
        fresh_judged: 1,
        invalidated_pending: 0,
      },
      fetch: null,
    });
    expect(Number.isInteger(body.percent)).toBe(true);
  });

  it("reports zero counts and percent 0 for a round without pairs", async () => {
    const roundId = crypto.randomUUID();
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: "empty-round",
      status: "rating",
    });
    const res = await getProgress(cookies[userIdA], roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "rating",
      project_id: projectId,
      total: 0,
      pending: 0,
      rating: 0,
      arbitration: 0,
      invalidated: 0,
      finalized: 0,
      percent: 0,
      reuse: {
        reused: 0,
        fresh_judged: 0,
        invalidated_pending: 0,
      },
      fetch: null,
    });
  });
});
