/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type Database } from "../src/db/client";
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
  tenants,
  users,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { syncRoundStatus } from "@queryjudge/core/judging/round-status";
import { resolvePairVotes } from "@queryjudge/core/judging/votes";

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

let db: Database;
let projectId = "";
let queryId = "";
let tenantId = "";
let userIdA = "";
let cookieA = "";
let userIdB = "";
let cookieB = "";
let outsiderCookie = "";

async function makeUser(email: string, forTenant: string) {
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
    role: "rater",
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  return { userId, cookie: `re_session=${token}` };
}

/**
 * Creates a rating round (or reuses `existingRoundId`) with one snapshot +
 * pair for the given product, plus an 'assigned' assignment for A (and B).
 * Returns the ids the submission flow under test operates on. Pairs are
 * created directly so each scenario is independent of global dispatch order.
 */
async function makePair(
  productId: string,
  withSecondJudge: boolean,
  existingRoundId?: string,
): Promise<{ roundId: string; pairId: string; assignmentA: string; assignmentB: string }> {
  const roundId = existingRoundId ?? crypto.randomUUID();
  if (!existingRoundId) {
    await db.insert(evalRounds).values({
      id: roundId,
      projectId,
      name: `round-${productId}`,
      status: "rating",
    });
  }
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
    rank: 1,
  });
  const assignmentA = crypto.randomUUID();
  await db.insert(assignments).values({
    id: assignmentA,
    pairId,
    userId: userIdA,
    seq: 1,
  });
  const assignmentB = crypto.randomUUID();
  if (withSecondJudge) {
    await db.insert(assignments).values({
      id: assignmentB,
      pairId,
      userId: userIdB,
      seq: 2,
    });
  }
  return { roundId, pairId, assignmentA, assignmentB };
}

function submit(cookie: string, assignmentId: string, body: unknown): Promise<Response> {
  return SELF.fetch(`${BASE}/api/tasks/${assignmentId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

async function pairRow(pairId: string) {
  const rows = await db.select().from(pairs).where(eq(pairs.id, pairId));
  return rows[0];
}

async function judgmentsFor(pairId: string) {
  return db.select().from(judgments).where(eq(judgments.pairId, pairId));
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Judgments Tenant" });
  projectId = crypto.randomUUID();
  await db
    .insert(projects)
    .values({ id: projectId, tenantId, name: "Judgments Project" });
  queryId = crypto.randomUUID();
  await db
    .insert(queries)
    .values({ id: queryId, projectId, text: "coffee maker", hash: "hash-coffee-maker" });

  const a = await makeUser("a@example.com", tenantId);
  userIdA = a.userId;
  cookieA = a.cookie;
  const b = await makeUser("b@example.com", tenantId);
  userIdB = b.userId;
  cookieB = b.cookie;

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  outsiderCookie = (await makeUser("outsider@example.com", otherTenantId)).cookie;
});

describe("POST /api/tasks/:assignmentId/submit", () => {
  it("returns 401 unauthenticated and 404 for unknown, cross-tenant, or another user's assignment", async () => {
    const { pairId, assignmentA } = await makePair("p-auth", true);

    const anon = await submit("", assignmentA, { grade: 3 });
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: "unauthorized" });

    const unknown = await submit(cookieA, crypto.randomUUID(), { grade: 3 });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "not_found" });

    const crossTenant = await submit(outsiderCookie, assignmentA, { grade: 3 });
    expect(crossTenant.status).toBe(404);
    expect(await crossTenant.json()).toEqual({ error: "not_found" });

    // B must not learn that A's assignment exists.
    const notMine = await submit(cookieB, assignmentA, { grade: 3 });
    expect(notMine.status).toBe(404);
    expect(await notMine.json()).toEqual({ error: "not_found" });

    expect(await judgmentsFor(pairId)).toHaveLength(0);
    expect((await pairRow(pairId)).status).toBe("pending");
  });

  it("returns 400 invalid_grade for out-of-range, non-integer, or non-numeric grades", async () => {
    const { pairId, assignmentA } = await makePair("p-grade", false);

    for (const grade of [4, -1, 2.5, "3", null, undefined]) {
      const res = await submit(cookieA, assignmentA, { grade });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_grade" });
    }

    // Nothing was recorded; the assignment stays claimable.
    expect(await judgmentsFor(pairId)).toHaveLength(0);
    const rows = await db
      .select({ status: assignments.status })
      .from(assignments)
      .where(eq(assignments.id, assignmentA));
    expect(rows[0].status).toBe("assigned");
  });

  it("returns 400 reason_required when a low grade has no reason, then accepts it with one", async () => {
    const { pairId, assignmentA } = await makePair("p-reason", false);

    for (const body of [{ grade: 1 }, { grade: 0, reason: "   " }]) {
      const res = await submit(cookieA, assignmentA, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "reason_required" });
    }
    expect(await judgmentsFor(pairId)).toHaveLength(0);

    const ok = await submit(cookieA, assignmentA, { grade: 1, reason: "irrelevant product" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ result: "recorded" });
  });

  it("records the first judgment: assignment submitted, pair moves to rating", async () => {
    const { pairId, assignmentA } = await makePair("p-first", false);

    const res = await submit(cookieA, assignmentA, { grade: 3 });
    expect(res.status).toBe(200);
    // The exact-shape assertion also guards against leaking the (not yet
    // existing) peer judgment in any field.
    expect(await res.json()).toEqual({ result: "recorded" });

    const [assignment] = await db
      .select()
      .from(assignments)
      .where(eq(assignments.id, assignmentA));
    expect(assignment.status).toBe("submitted");
    expect(assignment.submittedAt).not.toBeNull();

    const rows = await judgmentsFor(pairId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      pairId,
      assignmentId: assignmentA,
      source: "human",
      judgeId: userIdA,
      grade: 3,
    });
    expect(rows[0].reason).toBeNull();

    expect((await pairRow(pairId)).status).toBe("rating");
  });

  it("rejects a duplicate submission with 409 and writes nothing (Review Focus 4)", async () => {
    const { pairId, assignmentA } = await makePair("p-dup", false);

    const first = await submit(cookieA, assignmentA, { grade: 3 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ result: "recorded" });

    const dup = await submit(cookieA, assignmentA, { grade: 2 });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: "already_submitted" });

    // No second judgment, no further pair movement.
    expect(await judgmentsFor(pairId)).toHaveLength(1);
    expect((await pairRow(pairId)).status).toBe("rating");
  });

  it("finalizes the pair with a version-1 human gold label when both raters agree", async () => {
    const { pairId, assignmentA, assignmentB } = await makePair("p-agree", true);

    const first = await submit(cookieA, assignmentA, { grade: 3 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ result: "recorded" });

    const second = await submit(cookieB, assignmentB, { grade: 3 });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ result: "agreed" });

    expect((await pairRow(pairId)).status).toBe("finalized");

    const rows = await judgmentsFor(pairId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.judgeId).sort()).toEqual([userIdA, userIdB].sort());

    const labels = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.projectId, projectId),
          eq(goldLabels.queryId, queryId),
          eq(goldLabels.productId, "p-agree"),
        ),
      );
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 3, version: 1, source: "human", active: 1 });
  });

  it("moves an all-agree round to done when the last pair agrees", async () => {
    const { roundId, pairId, assignmentA, assignmentB } = await makePair("p-agree-done", true);

    const first = await submit(cookieA, assignmentA, { grade: 2 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ result: "recorded" });

    const second = await submit(cookieB, assignmentB, { grade: 2 });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ result: "agreed" });

    expect((await pairRow(pairId)).status).toBe("finalized");

    const rows = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId));
    expect(rows[0].status).toBe("done");

    const progress = await SELF.fetch(`${BASE}/api/rounds/${roundId}/progress`, {
      headers: { cookie: cookieA },
    });
    expect(progress.status).toBe(200);
    expect(await progress.json()).toEqual({
      status: "done",
      project_id: projectId,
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
  });

  it("handles two concurrent agreeing submissions without a 500 and writes exactly one gold label", async () => {
    // M2 backlog: concurrent finalization of the same pair used to race past
    // the active-label read and collide on gold_labels_active_key_unique,
    // surfacing a bare D1 500. The M7 finalize claim guard serializes the
    // race (one winner writes the label, the loser returns alreadyFinalized),
    // so both submissions now succeed and exactly one label version exists.
    const { roundId, pairId, assignmentA, assignmentB } = await makePair(
      "p-concurrent-agree",
      true,
    );

    const [resA, resB] = await Promise.all([
      submit(cookieA, assignmentA, { grade: 3 }),
      submit(cookieB, assignmentB, { grade: 3 }),
    ]);

    // Neither submission may surface a bare D1 500; both are accepted (one
    // may record while the other agrees, or both agree — either is correct).
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    const results = [await resA.json(), await resB.json()];
    for (const body of results) {
      expect(["recorded", "agreed"]).toContain((body as { result: string }).result);
    }

    // The pair finalized exactly once: one active version-1 gold label.
    expect((await pairRow(pairId)).status).toBe("finalized");
    const labels = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.projectId, projectId),
          eq(goldLabels.queryId, queryId),
          eq(goldLabels.productId, "p-concurrent-agree"),
        ),
      );
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 3, version: 1, active: 1 });

    const rounds = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId));
    expect(rounds[0].status).toBe("done");
  });

  it("sends a disagreeing pair to arbitration and moves a fully-disputed round to arbitrating", async () => {
    // The round's only pair: once it hits arbitration, nothing remains open.
    const { roundId, pairId, assignmentA, assignmentB } = await makePair("p-split", true);

    const first = await submit(cookieA, assignmentA, { grade: 3 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ result: "recorded" });

    const second = await submit(cookieB, assignmentB, { grade: 1, reason: "off-topic" });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ result: "to_arbitration" });

    expect((await pairRow(pairId)).status).toBe("arbitration");

    const rows = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId));
    expect(rows[0].status).toBe("arbitrating");
  });

  it("keeps the round in rating while other pairs are still open", async () => {
    const { roundId, pairId, assignmentA, assignmentB } = await makePair("p-open-a", true);
    // Second pair in the SAME round stays pending forever.
    await makePair("p-open-b", false, roundId);

    await submit(cookieA, assignmentA, { grade: 3 });
    const second = await submit(cookieB, assignmentB, { grade: 0, reason: "wrong category" });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ result: "to_arbitration" });

    expect((await pairRow(pairId)).status).toBe("arbitration");
    const rows = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.id, roundId));
    expect(rows[0].status).toBe("rating");
  });

  it.each([
    {
      resolution: "agreed",
      pairStatus: "finalized",
      roundStatus: "done",
      firstGrade: 3,
      secondGrade: 3,
      labelCount: 1,
    },
    {
      resolution: "to_arbitration",
      pairStatus: "arbitration",
      roundStatus: "arbitrating",
      firstGrade: 3,
      secondGrade: 1,
      labelCount: 0,
    },
  ] as const)(
    "returns $resolution for a late submission after $pairStatus resolution without rewriting the verdict",
    async ({ resolution, pairStatus, roundStatus, firstGrade, secondGrade, labelCount }) => {
      const productId = `p-late-${pairStatus}`;
      const { roundId, pairId, assignmentA, assignmentB } = await makePair(productId, true);
      await db.insert(judgments).values([
        {
          id: crypto.randomUUID(),
          pairId,
          assignmentId: assignmentA,
          source: "human",
          grade: firstGrade,
          judgeId: userIdA,
        },
        {
          id: crypto.randomUUID(),
          pairId,
          assignmentId: assignmentB,
          source: "human",
          grade: secondGrade,
          judgeId: userIdB,
        },
      ]);
      await expect(resolvePairVotes(db, pairId)).resolves.toBe(resolution);
      await syncRoundStatus(db, roundId);

      const pairBefore = await pairRow(pairId);
      expect(pairBefore.status).toBe(pairStatus);
      const labelKey = and(
        eq(goldLabels.projectId, projectId),
        eq(goldLabels.queryId, queryId),
        eq(goldLabels.productId, productId),
      );
      const labelsBefore = await db.select().from(goldLabels).where(labelKey);
      expect(labelsBefore).toHaveLength(labelCount);

      // Directly construct the delayed third request: both deciding votes
      // and the pair verdict predate its judgment insert and resolution.
      const lateRater = await makeUser(`late-${pairStatus}@example.com`, tenantId);
      const lateAssignment = crypto.randomUUID();
      await db.insert(assignments).values({
        id: lateAssignment,
        pairId,
        userId: lateRater.userId,
        seq: 3,
      });

      const response = await submit(lateRater.cookie, lateAssignment, { grade: 2 });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ result: resolution });

      // A late resolution must not repeat finalizePair (which would create
      // gold label v2) or rewrite the already-resolved pair.
      expect(await pairRow(pairId)).toEqual(pairBefore);
      expect(await db.select().from(goldLabels).where(labelKey)).toEqual(labelsBefore);
      expect(await judgmentsFor(pairId)).toHaveLength(3);

      // The route repeats syncRoundStatus for terminal responses. Starting
      // from the already-synced round proves that this repetition is safe.
      const [round] = await db.select().from(evalRounds).where(eq(evalRounds.id, roundId));
      expect(round.status).toBe(roundStatus);
    },
  );
});

describe("POST /api/tasks/:assignmentId/submit — golden path", () => {
  it("persists the submitted reason on the golden_results row", async () => {
    const goldenTaskId = crypto.randomUUID();
    await db.insert(goldenTasks).values({
      id: goldenTaskId,
      projectId,
      queryId,
      productId: "golden-p1",
      grade: 3,
      rationale: "rationale-golden-p1",
    });
    const assignmentId = crypto.randomUUID();
    await db.insert(assignments).values({
      id: assignmentId,
      pairId: null,
      userId: userIdA,
      kind: "golden",
      seq: 1,
      status: "assigned",
      goldenTaskId,
    });

    const res = await submit(cookieA, assignmentId, {
      grade: 1,
      reason: "边缘相关：类目相近但关键属性不符",
    });
    expect(res.status).toBe(200);

    const rows = await db
      .select()
      .from(goldenResults)
      .where(eq(goldenResults.assignmentId, assignmentId));
    expect(rows).toHaveLength(1);
    expect(rows[0].grade).toBe(1);
    expect(rows[0].correct).toBe(0);
    // The reason the rater was required to type must not be discarded —
    // my/assignments re-emits it so probes stay indistinguishable.
    expect(rows[0].reason).toBe("边缘相关：类目相近但关键属性不符");
  });
});
