/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldLabels,
  goldenTasks,
  judgments,
  llmCascadeRoutings,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  resampleRecords,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { parseQcConfig } from "@queryjudge/core/judging/breaker";
import { syncRoundStatus } from "@queryjudge/core/judging/round-status";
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

let db: DrizzleDb;
let tenantId = "";
let adminCookie = "";
let outsiderCookie = "";

interface User {
  userId: string;
  cookie: string;
}

interface ProjectCtx {
  projectId: string;
  queryId: string;
}

const CASCADE_CONFIG = {
  judging: { mode: "llm_cascade", llm_config_ids: ["primary", "secondary"] },
};

interface TaskBody {
  task: null | {
    assignment_id: string;
    pair: { id: string; rank: number };
    query: { text: string };
    product: Record<string, unknown>;
    grading: { levels: number };
  };
}

let emailSeq = 0;
const uniqueEmail = (prefix: string) => `${prefix}-${++emailSeq}@example.com`;

async function makeUser(
  email: string,
  roles: MembershipRole[],
  forTenant: string = tenantId,
): Promise<User> {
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
  return { userId, cookie: `re_session=${token}` };
}

/** A user with the given memberships plus a qualified row for projectId. */
async function makeRater(
  prefix: string,
  projectId: string,
  roles: MembershipRole[] = ["rater"],
): Promise<User> {
  const user = await makeUser(uniqueEmail(prefix), roles);
  await qualifyRater(db, projectId, user.userId);
  return user;
}

async function makeProject(
  name: string,
  qcConfig: Record<string, unknown> = {},
): Promise<ProjectCtx> {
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
  status: "draft" | "rating" = "rating",
  config: Record<string, unknown> = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id,
    projectId,
    name: `round-${id.slice(0, 8)}`,
    status,
    config: JSON.stringify(config),
  });
  return id;
}

async function addPair(
  ctx: ProjectCtx,
  roundId: string,
  productId: string,
  rank: number,
): Promise<string> {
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
    rank,
  });
  return pairId;
}

async function addRouting(
  pairId: string,
  roundId: string,
  decision: "finalize_single" | "escalate",
): Promise<void> {
  await db.insert(llmCascadeRoutings).values({
    id: crypto.randomUUID(),
    pairId,
    roundId,
    decision,
  });
}

async function addCascadeWavePairs(
  ctx: ProjectCtx,
  roundId: string,
  count: number,
): Promise<string[]> {
  const snapshotRows: Array<typeof productSnapshots.$inferInsert> = [];
  const pairRows: Array<typeof pairs.$inferInsert> = [];
  const routingRows: Array<typeof llmCascadeRoutings.$inferInsert> = [];
  const pairIds: string[] = [];
  for (let i = 0; i < count; i++) {
    const productId = `wave-${roundId}-${i}`;
    const snapshotId = crypto.randomUUID();
    const pairId = crypto.randomUUID();
    pairIds.push(pairId);
    snapshotRows.push({
      id: snapshotId,
      projectId: ctx.projectId,
      productId,
      title: `Wave Product ${i}`,
      fingerprint: `fp-${productId}`,
      roundId,
    });
    pairRows.push({
      id: pairId,
      roundId,
      queryId: ctx.queryId,
      productId,
      snapshotId,
      rank: i + 1,
      status: "finalized",
      humanVotesRequired: 0,
    });
    routingRows.push({
      id: crypto.randomUUID(),
      pairId,
      roundId,
      decision: "finalize_single",
      triggers: "[]",
    });
  }
  // Ten rows per statement stays below D1's 100-bound-variable limit for all
  // three seed shapes. The observed wave itself starts after seeding.
  for (let i = 0; i < count; i += 10) {
    await db.insert(productSnapshots).values(snapshotRows.slice(i, i + 10));
    await db.insert(pairs).values(pairRows.slice(i, i + 10));
    await db.insert(llmCascadeRoutings).values(routingRows.slice(i, i + 10));
  }
  return pairIds;
}

function observedDb(onPrepare: (query: string) => void): D1Database {
  const target = env.DB;
  return new Proxy(target, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (query: string) => {
          onPrepare(query);
          return target.prepare(query);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

async function finalizeAddedPair(pairId: string): Promise<void> {
  await db.update(pairs).set({ status: "finalized" }).where(eq(pairs.id, pairId));
}

async function addInitialAssignment(
  pairId: string,
  userId: string,
  seq: number,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(assignments).values({ id, pairId, userId, seq });
  return id;
}

function submitGrade(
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

/**
 * Drives one pair through the real dual-rating flow. Agreeing grades
 * finalize the pair (and complete the round when it is the last open
 * pair); disagreeing grades send it to arbitration.
 */
async function finalizePairViaApi(
  ctx: ProjectCtx,
  roundId: string,
  productId: string,
  rank: number,
  a: User,
  b: User,
  gradeA = 3,
  gradeB = 3,
): Promise<{ pairId: string; assignmentA: string; assignmentB: string }> {
  const pairId = await addPair(ctx, roundId, productId, rank);
  const assignmentA = await addInitialAssignment(pairId, a.userId, 1);
  const assignmentB = await addInitialAssignment(pairId, b.userId, 2);
  const r1 = await submitGrade(a.cookie, assignmentA, { grade: gradeA });
  expect(r1.status).toBe(200);
  const bodyB: Record<string, unknown> = { grade: gradeB };
  if (gradeB < 2) {
    bodyB.reason = "off-topic";
  }
  const r2 = await submitGrade(b.cookie, assignmentB, bodyB);
  expect(r2.status).toBe(200);
  return { pairId, assignmentA, assignmentB };
}

function triggerResample(roundId: string, cookie: string = adminCookie): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${roundId}/resample`, {
    method: "POST",
    headers: { cookie },
  });
}

function fetchNext(cookie: string, projectId: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${projectId}/tasks/next`, {
    headers: { cookie },
  });
}

function nextCase(cookie: string, projectId: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${projectId}/arbitration/next`, {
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

async function roundStatus(roundId: string): Promise<string> {
  const rows = await db
    .select({ status: evalRounds.status })
    .from(evalRounds)
    .where(eq(evalRounds.id, roundId));
  return rows[0].status;
}

async function pairStatus(pairId: string): Promise<string> {
  const rows = await db
    .select({ status: pairs.status })
    .from(pairs)
    .where(eq(pairs.id, pairId));
  return rows[0].status;
}

async function resampleAssignmentsForRound(roundId: string) {
  return db
    .select({
      id: assignments.id,
      pairId: assignments.pairId,
      userId: assignments.userId,
      status: assignments.status,
      seq: assignments.seq,
      kind: assignments.kind,
    })
    .from(assignments)
    .innerJoin(pairs, eq(assignments.pairId, pairs.id))
    .where(and(eq(pairs.roundId, roundId), eq(assignments.kind, "resample")));
}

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

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);

  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Resample Tenant" });
  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Resample Other" });

  adminCookie = (await makeUser(uniqueEmail("admin"), ["tenant_admin"])).cookie;
  outsiderCookie = (
    await makeUser(uniqueEmail("outsider"), ["tenant_admin"], otherTenantId)
  ).cookie;
});

describe("POST /api/rounds/:id/resample — trigger conditions", () => {
  it("enforces auth, role, tenancy, and the done-round precondition", async () => {
    const ctx = await makeProject("Trigger Guards");
    const a = await makeRater("tg-a", ctx.projectId);
    const b = await makeRater("tg-b", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    await finalizePairViaApi(ctx, roundId, "tg1", 1, a, b);
    expect(await roundStatus(roundId)).toBe("done");

    const anon = await triggerResample(roundId, "");
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: "unauthorized" });

    const rater = await triggerResample(roundId, a.cookie);
    expect(rater.status).toBe(403);
    expect(await rater.json()).toEqual({ error: "forbidden" });

    const unknown = await triggerResample(crypto.randomUUID());
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "not_found" });

    const crossTenant = await triggerResample(roundId, outsiderCookie);
    expect(crossTenant.status).toBe(404);
    expect(await crossTenant.json()).toEqual({ error: "not_found" });

    const ratingRound = await makeRound(ctx.projectId);
    const notDone = await triggerResample(ratingRound);
    expect(notDone.status).toBe(409);
    expect(await notDone.json()).toEqual({ error: "round_not_done" });

    const draftRound = await makeRound(ctx.projectId, "draft");
    const draft = await triggerResample(draftRound);
    expect(draft.status).toBe(409);
    expect(await draft.json()).toEqual({ error: "round_not_done" });

    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(0);
    expect(await resampleAssignmentsForRound(ratingRound)).toHaveLength(0);
    expect(await resampleAssignmentsForRound(draftRound)).toHaveLength(0);
  });

  it("samples a done round and assigns an uninvolved qualified rater", async () => {
    // Default qc_config → resampleRatio 0.10; one candidate → at least 1.
    const ctx = await makeProject("Basic Trigger");
    const a = await makeRater("bt-a", ctx.projectId);
    const b = await makeRater("bt-b", ctx.projectId);
    const c = await makeRater("bt-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "bt1", 1, a, b);
    expect(await roundStatus(roundId)).toBe("done");

    const res = await triggerResample(roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sampled: 1, skipped: 0 });

    const rows = await resampleAssignmentsForRound(roundId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      pairId,
      userId: c.userId,
      status: "assigned",
      seq: 3,
      kind: "resample",
    });
  });

  it("is idempotent while resample assignments are still outstanding", async () => {
    const ctx = await makeProject("Idempotent Trigger");
    const a = await makeRater("id-a", ctx.projectId);
    const b = await makeRater("id-b", ctx.projectId);
    await makeRater("id-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    await finalizePairViaApi(ctx, roundId, "id1", 1, a, b);

    const first = await triggerResample(roundId);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ sampled: 1, skipped: 0 });

    const second = await triggerResample(roundId);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      sampled: 0,
      skipped: 0,
      already_in_progress: true,
    });
    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(1);
  });

  it("samples only fresh pairs (reuse_flag = 0)", async () => {
    const ctx = await makeProject("Fresh Only", { resampleRatio: 1 });
    const a = await makeRater("fo-a", ctx.projectId);
    const b = await makeRater("fo-b", ctx.projectId);
    await makeRater("fo-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const reused = await finalizePairViaApi(ctx, roundId, "fo1", 1, a, b);
    const fresh = await finalizePairViaApi(ctx, roundId, "fo2", 2, a, b);
    expect(await roundStatus(roundId)).toBe("done");

    await db.update(pairs).set({ reuseFlag: 1 }).where(eq(pairs.id, reused.pairId));

    const res = await triggerResample(roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sampled: 1, skipped: 0 });

    const rows = await resampleAssignmentsForRound(roundId);
    expect(rows).toHaveLength(1);
    expect(rows[0].pairId).toBe(fresh.pairId);
  });

  it("samples every candidate when the ratio covers them all", async () => {
    const ctx = await makeProject("Full Sample", { resampleRatio: 1 });
    const a = await makeRater("fs-a", ctx.projectId);
    const b = await makeRater("fs-b", ctx.projectId);
    const c = await makeRater("fs-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const p1 = await finalizePairViaApi(ctx, roundId, "fs1", 1, a, b);
    const p2 = await finalizePairViaApi(ctx, roundId, "fs2", 2, a, b);

    const res = await triggerResample(roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sampled: 2, skipped: 0 });

    const rows = await resampleAssignmentsForRound(roundId);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.pairId))).toEqual(
      new Set([p1.pairId, p2.pairId]),
    );
    expect(rows.every((r) => r.userId === c.userId)).toBe(true);
  });

  it("draws at least one pair when candidates exist", async () => {
    const ctx = await makeProject("Floor Sample", { resampleRatio: 0.1 });
    const a = await makeRater("fl-a", ctx.projectId);
    const b = await makeRater("fl-b", ctx.projectId);
    await makeRater("fl-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    await finalizePairViaApi(ctx, roundId, "fl1", 1, a, b);
    await finalizePairViaApi(ctx, roundId, "fl2", 2, a, b);
    await finalizePairViaApi(ctx, roundId, "fl3", 3, a, b);

    // round(3 * 0.1) = 0 → the floor of one pair applies.
    const res = await triggerResample(roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sampled: 1, skipped: 0 });
    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(1);
  });

  it("excludes initial judges and the pair's arbitrator from candidacy", async () => {
    const ctx = await makeProject("Exclusion");
    const a = await makeRater("ex-a", ctx.projectId);
    const b = await makeRater("ex-b", ctx.projectId);
    const x = await makeRater("ex-x", ctx.projectId, ["rater", "arbitrator"]);
    const y = await makeRater("ex-y", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "ex1", 1, a, b, 3, 1);
    expect(await pairStatus(pairId)).toBe("arbitration");

    const verdict = await arbitrate(x.cookie, pairId, {
      grade: 2,
      reason: "middle ground",
    });
    expect(verdict.status).toBe(200);
    expect(await roundStatus(roundId)).toBe("done");

    const res = await triggerResample(roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sampled: 1, skipped: 0 });

    // a/b judged the pair, x arbitrated it → only y is eligible.
    const rows = await resampleAssignmentsForRound(roundId);
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(y.userId);
  });

  it("excludes qualified users who cannot receive ordinary dispatch", async () => {
    const ctx = await makeProject("Dispatch Eligibility", { resampleRatio: 1 });
    const a = await makeRater("de-a", ctx.projectId);
    const b = await makeRater("de-b", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    await finalizePairViaApi(ctx, roundId, "de1", 1, a, b);

    // All four can pass an exam and therefore have a qualified row, but
    // tasks/next would never dispatch ordinary work to any of them.
    const noMembership = await makeUser(uniqueEmail("de-no-membership"), []);
    await qualifyRater(db, ctx.projectId, noMembership.userId);

    const arbitratorOnly = await makeUser(uniqueEmail("de-arbitrator"), ["arbitrator"]);
    await qualifyRater(db, ctx.projectId, arbitratorOnly.userId);

    const disabled = await makeRater("de-disabled", ctx.projectId);
    await db.update(users).set({ status: "disabled" }).where(eq(users.id, disabled.userId));

    const otherProject = await makeProject("Dispatch Eligibility Other");
    const crossProject = await makeUser(uniqueEmail("de-cross-project"), []);
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId: crossProject.userId,
      tenantId,
      role: "rater",
      projectId: otherProject.projectId,
    });
    await qualifyRater(db, ctx.projectId, crossProject.userId);

    const res = await triggerResample(roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sampled: 0, skipped: 1 });
    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(0);
  });

  it("skips pairs with no eligible rater", async () => {
    const ctx = await makeProject("No Eligible");
    const a = await makeRater("ne-a", ctx.projectId);
    const b = await makeRater("ne-b", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "ne1", 1, a, b);

    const res = await triggerResample(roundId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sampled: 0, skipped: 1 });

    const rows = await resampleAssignmentsForRound(roundId);
    expect(rows).toHaveLength(0);
    // The pair itself is untouched.
    expect(await pairStatus(pairId)).toBe("finalized");
  });
});

describe("resample presentation — GET /api/projects/:id/tasks/next", () => {
  it("serves the caller's pending resample assignment first, in the exact pair-task shape", async () => {
    const ctx = await makeProject("Resample Present", { goldenMixRatio: 1 });
    const a = await makeRater("rp-a", ctx.projectId);
    const b = await makeRater("rp-b", ctx.projectId);
    const c = await makeRater("rp-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "rp1", 1, a, b);

    // An eligible golden task exists and the mix ratio is 1: without the
    // resample priority, every tasks/next call would serve golden.
    await db.insert(goldenTasks).values({
      id: crypto.randomUUID(),
      projectId: ctx.projectId,
      queryId: ctx.queryId,
      productId: "rg1",
      grade: 3,
      rationale: "golden rationale",
    });

    const trig = await triggerResample(roundId);
    expect(await trig.json()).toEqual({ sampled: 1, skipped: 0 });
    const created = await resampleAssignmentsForRound(roundId);
    expect(created).toHaveLength(1);
    expect(created[0].userId).toBe(c.userId);

    // The assignee gets the resample task, not a golden one (priority).
    const res = await fetchNext(c.cookie, ctx.projectId);
    expect(res.status).toBe(200);
    const { task } = (await res.json()) as TaskBody;
    expect(task).not.toBeNull();
    expect(task!.pair.id).toBe(pairId);
    expect(task!.assignment_id).toBe(created[0].id);
    expect(task!.query).toEqual({ text: "query-Resample Present" });
    expect(task!.product.title).toBe("Product rp1");
    expect(task!.grading).toEqual({ levels: 4 });

    // Review Focus 1: key-for-key identical to a normal pair task.
    const normal = await makeProject("Resample Normal Shape");
    await qualifyRater(db, normal.projectId, c.userId);
    const normalRound = await makeRound(normal.projectId);
    await addPair(normal, normalRound, "np1", 1);
    const normalRes = await fetchNext(c.cookie, normal.projectId);
    const normalTask = ((await normalRes.json()) as TaskBody).task;
    expect(normalTask).not.toBeNull();

    const resampleKeys = new Set<string>();
    collectKeys(task, resampleKeys);
    const normalKeys = new Set<string>();
    collectKeys(normalTask, normalKeys);
    expect(resampleKeys).toEqual(normalKeys);
    for (const forbidden of ["kind", "source", "resample", "original_grade"]) {
      expect(resampleKeys.has(forbidden)).toBe(false);
    }

    // A non-assignee (initial judge A) is never served the resample; the
    // golden mix wins for them instead.
    const aRes = await fetchNext(a.cookie, ctx.projectId);
    const aTask = ((await aRes.json()) as TaskBody).task;
    expect(aTask).not.toBeNull();
    expect(aTask!.pair.id).not.toBe(pairId);
    const aAssignment = await db
      .select({ kind: assignments.kind })
      .from(assignments)
      .where(eq(assignments.id, aTask!.assignment_id));
    expect(aAssignment[0].kind).toBe("golden");

    // Once the resample is submitted, the assignee falls through to golden.
    const sub = await submitGrade(c.cookie, created[0].id, { grade: 3 });
    expect(sub.status).toBe(200);
    const cNext = await fetchNext(c.cookie, ctx.projectId);
    const cTask = ((await cNext.json()) as TaskBody).task;
    expect(cTask).not.toBeNull();
    const cAssignment = await db
      .select({ kind: assignments.kind })
      .from(assignments)
      .where(eq(assignments.id, cTask!.assignment_id));
    expect(cAssignment[0].kind).toBe("golden");
  });
});

describe("resample submission — POST /api/tasks/:assignmentId/submit", () => {
  it("mirrors normal submission semantics: ownership, duplicate, grade validation", async () => {
    const ctx = await makeProject("Resample Submit");
    const a = await makeRater("rs-a", ctx.projectId);
    const b = await makeRater("rs-b", ctx.projectId);
    const c = await makeRater("rs-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "rs1", 1, a, b);

    await triggerResample(roundId);
    const created = await resampleAssignmentsForRound(roundId);
    expect(created).toHaveLength(1);
    const assignmentId = created[0].id;

    // Another user's assignment is the same 404 as a missing one.
    const notMine = await submitGrade(b.cookie, assignmentId, { grade: 3 });
    expect(notMine.status).toBe(404);
    expect(await notMine.json()).toEqual({ error: "not_found" });

    const badGrade = await submitGrade(c.cookie, assignmentId, { grade: 4 });
    expect(badGrade.status).toBe(400);
    expect(await badGrade.json()).toEqual({ error: "invalid_grade" });

    const noReason = await submitGrade(c.cookie, assignmentId, { grade: 1 });
    expect(noReason.status).toBe(400);
    expect(await noReason.json()).toEqual({ error: "reason_required" });

    const ok = await submitGrade(c.cookie, assignmentId, { grade: 3 });
    expect(ok.status).toBe(200);
    // The exact shape of a normal first submission.
    expect(await ok.json()).toEqual({ result: "recorded" });

    const dup = await submitGrade(c.cookie, assignmentId, { grade: 3 });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: "already_submitted" });

    const rows = await db
      .select()
      .from(judgments)
      .where(eq(judgments.pairId, pairId));
    expect(rows).toHaveLength(3);
    const resampleJudgment = rows.find((r) => r.source === "resample");
    expect(resampleJudgment).toMatchObject({
      pairId,
      assignmentId,
      judgeId: c.userId,
      grade: 3,
    });

    const records = await db
      .select()
      .from(resampleRecords)
      .where(eq(resampleRecords.pairId, pairId));
    expect(records).toHaveLength(1);
  });

  it("stays consistent under concurrent recovery retries of a crashed resample claim", async () => {
    const ctx = await makeProject("Resample Concurrent Recovery");
    const a = await makeRater("rcr-a", ctx.projectId);
    const b = await makeRater("rcr-b", ctx.projectId);
    const c = await makeRater("rcr-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "rcr1", 1, a, b);

    await triggerResample(roundId);
    const created = await resampleAssignmentsForRound(roundId);
    expect(created).toHaveLength(1);
    const assignmentId = created[0].id;

    // Simulate the crashed first attempt: the assignment was claimed
    // (status='submitted') but the atomic write batch never committed, so
    // there is no judgment and no record. Both concurrent retries below
    // observe this exact state and resume it (the existence check is outside
    // the batch, so without a guard both can pass it).
    await db
      .update(assignments)
      .set({ status: "submitted", submittedAt: new Date() })
      .where(eq(assignments.id, assignmentId));

    const [r1, r2] = await Promise.all([
      submitGrade(c.cookie, assignmentId, { grade: 1, reason: "completely irrelevant" }),
      submitGrade(c.cookie, assignmentId, { grade: 1, reason: "completely irrelevant" }),
    ]);

    // Exactly one resume succeeds and the loser receives a clean 409; neither
    // retry may surface a bare 500.
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);

    // Exactly one resample judgment and one record may exist for the
    // assignment — a concurrent retry must not double-write.
    const judgmentRows = await db
      .select({ id: judgments.id })
      .from(judgments)
      .where(
        and(eq(judgments.assignmentId, assignmentId), eq(judgments.source, "resample")),
      );
    expect(judgmentRows).toHaveLength(1);
    const recordRows = await db
      .select({ id: resampleRecords.id })
      .from(resampleRecords)
      .where(eq(resampleRecords.pairId, pairId));
    expect(recordRows).toHaveLength(1);
  });

  it("non-overturn leaves labels, pair, round and QC stats untouched (Review Focus 2)", async () => {
    const ctx = await makeProject("Resample Hold");
    const a = await makeRater("rh-a", ctx.projectId);
    const b = await makeRater("rh-b", ctx.projectId);
    const c = await makeRater("rh-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "rh1", 1, a, b);
    expect(await roundStatus(roundId)).toBe("done");

    await triggerResample(roundId);
    const created = await resampleAssignmentsForRound(roundId);
    const sub = await submitGrade(c.cookie, created[0].id, { grade: 3 });
    expect(sub.status).toBe(200);
    expect(await sub.json()).toEqual({ result: "recorded" });

    // Nothing moved: pair finalized, round done, gold label untouched.
    expect(await pairStatus(pairId)).toBe("finalized");
    expect(await roundStatus(roundId)).toBe("done");
    const labels = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.projectId, ctx.projectId),
          eq(goldLabels.queryId, ctx.queryId),
          eq(goldLabels.productId, "rh1"),
        ),
      );
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({
      grade: 3,
      version: 1,
      active: 1,
      source: "human",
    });

    const records = await db
      .select()
      .from(resampleRecords)
      .where(eq(resampleRecords.pairId, pairId));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      roundId,
      pairId,
      originalGrade: 3,
      regrade: 3,
      overturned: 0,
    });

    // Review Focus 2: the resample judgment never enters the dual-rating
    // agreement stats — the pair still counts exactly once, via its two
    // initial judgments.
    const qc = await SELF.fetch(`${BASE}/api/rounds/${roundId}/qc`, {
      headers: { cookie: adminCookie },
    });
    expect(qc.status).toBe(200);
    const qcBody = (await qc.json()) as Record<string, unknown>;
    expect(qcBody.totalJudged).toBe(1);
    expect(qcBody.agreed).toBe(1);
    expect(qcBody.agreementRate).toBe(1);

    const progress = await SELF.fetch(`${BASE}/api/rounds/${roundId}/progress`, {
      headers: { cookie: adminCookie },
    });
    expect(progress.status).toBe(200);
    const progressBody = (await progress.json()) as Record<string, unknown>;
    expect(progressBody.status).toBe("done");
    expect(progressBody.finalized).toBe(1);
    expect(progressBody.percent).toBe(100);

    // Re-trigger: the pair is a candidate again, but a/b judged it and c
    // already resampled it — nobody is eligible.
    const again = await triggerResample(roundId);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ sampled: 0, skipped: 1 });
    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(1);
  });

  it("rolls back an interrupted overturn atomically and resumes it on retry", async () => {
    const ctx = await makeProject("Resample Atomic Retry");
    const a = await makeRater("ra-a", ctx.projectId);
    const b = await makeRater("ra-b", ctx.projectId);
    const c = await makeRater("ra-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const { pairId } = await finalizePairViaApi(ctx, roundId, "ra1", 1, a, b);

    await triggerResample(roundId);
    const created = await resampleAssignmentsForRound(roundId);
    expect(created).toHaveLength(1);
    const assignmentId = created[0].id;
    const triggerName = `fail_reflow_${pairId.replaceAll("-", "")}`;
    await env.DB.prepare(`
      CREATE TRIGGER "${triggerName}"
      BEFORE UPDATE OF "status" ON "pairs"
      WHEN "old"."id" = '${pairId}' AND "new"."status" = 'arbitration'
      BEGIN
        SELECT RAISE(ABORT, 'forced pair reflow failure');
      END
    `).run();

    try {
      const failed = await submitGrade(c.cookie, assignmentId, {
        grade: 1,
        reason: "completely irrelevant",
      });
      expect(failed.status).toBe(500);

      const partialJudgments = await db
        .select({ id: judgments.id })
        .from(judgments)
        .where(
          and(
            eq(judgments.assignmentId, assignmentId),
            eq(judgments.source, "resample"),
          ),
        );
      const partialRecords = await db
        .select({ id: resampleRecords.id })
        .from(resampleRecords)
        .where(eq(resampleRecords.pairId, pairId));
      expect(partialJudgments).toHaveLength(0);
      expect(partialRecords).toHaveLength(0);
      expect(await pairStatus(pairId)).toBe("finalized");
      expect(await roundStatus(roundId)).toBe("done");
      const claimed = await db
        .select({ status: assignments.status })
        .from(assignments)
        .where(eq(assignments.id, assignmentId));
      expect(claimed[0].status).toBe("submitted");
    } finally {
      await env.DB.prepare(`DROP TRIGGER IF EXISTS "${triggerName}"`).run();
    }

    // The first attempt claimed the assignment before the atomic batch. A
    // retry must resume that incomplete claim rather than strand it at 409.
    const retry = await submitGrade(c.cookie, assignmentId, {
      grade: 1,
      reason: "completely irrelevant",
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ result: "recorded" });
    expect(await pairStatus(pairId)).toBe("arbitration");
    expect(await roundStatus(roundId)).toBe("arbitrating");

    const recoveredJudgments = await db
      .select({ id: judgments.id })
      .from(judgments)
      .where(
        and(
          eq(judgments.assignmentId, assignmentId),
          eq(judgments.source, "resample"),
        ),
      );
    const recoveredRecords = await db
      .select()
      .from(resampleRecords)
      .where(eq(resampleRecords.pairId, pairId));
    expect(recoveredJudgments).toHaveLength(1);
    expect(recoveredRecords).toHaveLength(1);
    expect(recoveredRecords[0].overturned).toBe(1);
  });

  it("overturn reflows the pair to arbitration, reopens the round, and the verdict finalizes a new label version (Review Focus 4)", async () => {
    const ctx = await makeProject("Resample Reflow");
    const a = await makeRater("rf-a", ctx.projectId);
    const b = await makeRater("rf-b", ctx.projectId);
    // c is a qualified rater AND an arbitrator, so the self-arbitration
    // guard can be exercised on the reflowed pair.
    const c = await makeRater("rf-c", ctx.projectId, ["rater", "arbitrator"]);
    const arb = await makeUser(uniqueEmail("rf-arb"), ["arbitrator"]);
    const roundId = await makeRound(ctx.projectId);
    const { pairId, assignmentA, assignmentB } = await finalizePairViaApi(
      ctx,
      roundId,
      "rf1",
      1,
      a,
      b,
    );
    expect(await roundStatus(roundId)).toBe("done");

    await triggerResample(roundId);
    const created = await resampleAssignmentsForRound(roundId);
    expect(created).toHaveLength(1);
    expect(created[0].userId).toBe(c.userId);

    // c overturns: grade 1 vs the active label's 3.
    const sub = await submitGrade(c.cookie, created[0].id, {
      grade: 1,
      reason: "completely irrelevant",
    });
    expect(sub.status).toBe(200);
    // Blind: the response is indistinguishable from a non-overturn.
    expect(await sub.json()).toEqual({ result: "recorded" });

    // The reflow: pair back to arbitration, round done → arbitrating.
    expect(await pairStatus(pairId)).toBe("arbitration");
    expect(await roundStatus(roundId)).toBe("arbitrating");

    const records = await db
      .select()
      .from(resampleRecords)
      .where(eq(resampleRecords.pairId, pairId));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      roundId,
      pairId,
      originalGrade: 3,
      regrade: 1,
      overturned: 1,
    });

    // The gold label stays untouched until the arbitration verdict.
    const labelsBefore = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.projectId, ctx.projectId),
          eq(goldLabels.queryId, ctx.queryId),
          eq(goldLabels.productId, "rf1"),
        ),
      );
    expect(labelsBefore).toHaveLength(1);
    expect(labelsBefore[0]).toMatchObject({ grade: 3, version: 1, active: 1 });

    const midProgress = await SELF.fetch(`${BASE}/api/rounds/${roundId}/progress`, {
      headers: { cookie: adminCookie },
    });
    expect(await midProgress.json()).toEqual({
      status: "arbitrating",
      project_id: ctx.projectId,
      total: 1,
      pending: 0,
      rating: 0,
      arbitration: 1,
      invalidated: 0,
      finalized: 0,
      percent: 0,
      reuse: { reused: 0, fresh_judged: 0, invalidated_pending: 0 },
      fetch: null,
      llm: null,
    });

    // Self-arbitration guard: c re-graded this pair, so c can neither see
    // it as a case nor submit a verdict on it.
    const ownCase = await nextCase(c.cookie, ctx.projectId);
    expect(ownCase.status).toBe(200);
    expect(await ownCase.json()).toEqual({ case: null });
    const ownVerdict = await arbitrate(c.cookie, pairId, {
      grade: 2,
      reason: "trying to arbitrate own resample",
    });
    expect(ownVerdict.status).toBe(403);
    expect(await ownVerdict.json()).toEqual({ error: "forbidden" });

    // An uninvolved arbitrator gets the case: the two INITIAL judgments as
    // blind A/B slots (the resample judgment is never exposed).
    const arbCase = await nextCase(arb.cookie, ctx.projectId);
    expect(arbCase.status).toBe(200);
    const caseBody = (await arbCase.json()) as {
      case: { pair_id: string; judgments: Array<{ grade: number }> } | null;
    };
    expect(caseBody.case).not.toBeNull();
    expect(caseBody.case!.pair_id).toBe(pairId);
    expect(caseBody.case!.judgments).toHaveLength(2);
    expect(caseBody.case!.judgments.map((j) => j.grade).sort()).toEqual([3, 3]);

    const verdict = await arbitrate(arb.cookie, pairId, {
      grade: 2,
      reason: "partially relevant after all",
    });
    expect(verdict.status).toBe(200);
    expect(await verdict.json()).toEqual({ result: "arbitrated" });

    // Final ruling through the existing path: new gold label version.
    expect(await pairStatus(pairId)).toBe("finalized");
    const labels = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.projectId, ctx.projectId),
          eq(goldLabels.queryId, ctx.queryId),
          eq(goldLabels.productId, "rf1"),
        ),
      );
    expect(labels).toHaveLength(2);
    const v1 = labels.find((l) => l.version === 1)!;
    const v2 = labels.find((l) => l.version === 2)!;
    expect(v1).toMatchObject({ grade: 3, active: 0, supersededBy: v2.id });
    expect(v2).toMatchObject({
      grade: 2,
      source: "arbitration",
      active: 1,
      supersededBy: null,
    });

    const arbitrationRows = await db
      .select()
      .from(arbitrations)
      .where(eq(arbitrations.pairId, pairId));
    expect(arbitrationRows).toHaveLength(1);
    expect(arbitrationRows[0].arbitratorId).toBe(arb.userId);
    expect(JSON.parse(arbitrationRows[0].overruledAssignmentIds).sort()).toEqual(
      [assignmentA, assignmentB].sort(),
    );

    // The round completes again.
    expect(await roundStatus(roundId)).toBe("done");
    const finalProgress = await SELF.fetch(
      `${BASE}/api/rounds/${roundId}/progress`,
      { headers: { cookie: adminCookie } },
    );
    const finalBody = (await finalProgress.json()) as Record<string, unknown>;
    expect(finalBody.status).toBe("done");
    expect(finalBody.finalized).toBe(1);
    expect(finalBody.percent).toBe(100);
  });

  it("re-arbitration after a resample overturn closes the prior ruling and writes a fresh active one", async () => {
    const ctx = await makeProject("Re-Arbitration");
    const a = await makeRater("ra-a", ctx.projectId);
    const b = await makeRater("ra-b", ctx.projectId);
    const resampler = await makeRater("ra-c", ctx.projectId);
    const arb1 = await makeUser(uniqueEmail("ra-arb1"), ["arbitrator"]);
    const arb2 = await makeUser(uniqueEmail("ra-arb2"), ["arbitrator"]);
    const roundId = await makeRound(ctx.projectId);

    // Dispute → first arbitration → finalized, round done.
    const { pairId } = await finalizePairViaApi(ctx, roundId, "ra1", 1, a, b, 3, 1);
    expect(await pairStatus(pairId)).toBe("arbitration");
    const first = await arbitrate(arb1.cookie, pairId, {
      grade: 2,
      reason: "first ruling",
    });
    expect(first.status).toBe(200);
    expect(await roundStatus(roundId)).toBe("done");

    // Resample overturn reflows the pair back to arbitration.
    const trigger = await triggerResample(roundId);
    expect(trigger.status).toBe(200);
    const created = await resampleAssignmentsForRound(roundId);
    expect(created).toHaveLength(1);
    expect(created[0].userId).toBe(resampler.userId);
    const overturn = await submitGrade(resampler.cookie, created[0].id, {
      grade: 0,
      reason: "completely irrelevant",
    });
    expect(overturn.status).toBe(200);
    expect(await pairStatus(pairId)).toBe("arbitration");

    // The overturn closed the first ruling: it is now inactive history.
    const afterOverturn = await db
      .select()
      .from(arbitrations)
      .where(eq(arbitrations.pairId, pairId));
    expect(afterOverturn).toHaveLength(1);
    expect(afterOverturn[0]).toMatchObject({ arbitratorId: arb1.userId, active: 0 });

    // Re-arbitration writes a fresh ACTIVE ruling alongside the historical
    // one — the partial unique index permits it because the prior episode
    // was closed.
    const second = await arbitrate(arb2.cookie, pairId, {
      grade: 1,
      reason: "second ruling",
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ result: "arbitrated" });

    const all = await db
      .select()
      .from(arbitrations)
      .where(eq(arbitrations.pairId, pairId));
    expect(all).toHaveLength(2);
    const active = all.filter((r) => r.active === 1);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ arbitratorId: arb2.userId, grade: 1 });
    expect(all.find((r) => r.active === 0)).toMatchObject({
      arbitratorId: arb1.userId,
      grade: 2,
    });
    expect(await pairStatus(pairId)).toBe("finalized");
    expect(await roundStatus(roundId)).toBe("done");
  });
});

describe("cascade automatic stratified resample", () => {
  it("runs on the done flip and gives single-vote pairs twice the sampling weight", async () => {
    const ctx = await makeProject("Auto Weighted", { resampleRatio: 0.5 });
    const a = await makeRater("aw-a", ctx.projectId);
    const b = await makeRater("aw-b", ctx.projectId);
    await makeRater("aw-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId, "rating", CASCADE_CONFIG);

    const singleId = await addPair(ctx, roundId, "aw-single", 1);
    await finalizeAddedPair(singleId);
    await addRouting(singleId, roundId, "finalize_single");
    const doubleIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const pairId = await addPair(ctx, roundId, `aw-double-${i}`, i + 2);
      await finalizeAddedPair(pairId);
      await addRouting(pairId, roundId, "escalate");
      await addInitialAssignment(pairId, a.userId, 1);
      await addInitialAssignment(pairId, b.userId, 2);
      doubleIds.push(pairId);
    }

    // Hand-derived draw: unweighted Fisher–Yates at RNG=0 takes double[0]
    // and double[1]. Duplicating the single-vote entry makes it first instead.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      await syncRoundStatus(db, roundId);
    } finally {
      random.mockRestore();
    }

    expect(await roundStatus(roundId)).toBe("done");
    const rows = await resampleAssignmentsForRound(roundId);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.pairId)).size).toBe(2);
    const singleCount = rows.filter((r) => r.pairId === singleId).length;
    expect(singleCount / rows.length).toBeGreaterThan(1 / 4);
    expect(doubleIds).toContain(rows.find((r) => r.pairId !== singleId)!.pairId);
  });

  it("leaves non-cascade rounds on the manual-only path", async () => {
    const ctx = await makeProject("Auto Human", { resampleRatio: 1 });
    await makeRater("ah-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId);
    const pairId = await addPair(ctx, roundId, "ah1", 1);
    await finalizeAddedPair(pairId);

    await syncRoundStatus(db, roundId);

    expect(await roundStatus(roundId)).toBe("done");
    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(0);
  });

  it("does not start another automatic wave after an overturn reflows and completes again", async () => {
    const ctx = await makeProject("Auto Once", { resampleRatio: 1 });
    const resampler = await makeRater("ao-c", ctx.projectId);
    const arbitrator = await makeUser(uniqueEmail("ao-arb"), ["arbitrator"]);
    const roundId = await makeRound(ctx.projectId, "rating", CASCADE_CONFIG);
    const pairId = await addPair(ctx, roundId, "ao1", 1);
    await finalizeAddedPair(pairId);
    await addRouting(pairId, roundId, "finalize_single");
    await db.insert(goldLabels).values({
      id: crypto.randomUUID(),
      projectId: ctx.projectId,
      queryId: ctx.queryId,
      productId: "ao1",
      grade: 3,
      source: "llm",
    });

    await syncRoundStatus(db, roundId);
    const firstWave = await resampleAssignmentsForRound(roundId);
    expect(firstWave).toHaveLength(1);

    // The real overturn endpoint reflows the pair and reopens the round.
    const overturn = await submitGrade(resampler.cookie, firstWave[0].id, {
      grade: 1,
      reason: "completely irrelevant",
    });
    expect(overturn.status).toBe(200);
    expect(await pairStatus(pairId)).toBe("arbitration");
    expect(await roundStatus(roundId)).toBe("arbitrating");

    // Re-arbitration reaches the same done flip, but the completed historical
    // assignment suppresses a second automatic wave.
    const verdict = await arbitrate(arbitrator.cookie, pairId, {
      grade: 2,
      reason: "final ruling",
    });
    expect(verdict.status).toBe(200);
    expect(await roundStatus(roundId)).toBe("done");
    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(1);
  });

  it("keeps query work bounded for a 200-pair automatic wave", async () => {
    const ctx = await makeProject("Auto Large Wave", { resampleRatio: 1 });
    await makeRater("alw-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId, "rating", CASCADE_CONFIG);
    await addCascadeWavePairs(ctx, roundId, 200);
    const queries: string[] = [];
    const countedDb = createDb({
      ...env,
      DB: observedDb((query) => queries.push(query)),
    } as Env);

    await syncRoundStatus(countedDb, roundId);

    expect(await roundStatus(roundId)).toBe("done");
    expect(await resampleAssignmentsForRound(roundId)).toHaveLength(200);
    // Includes round transition/context reads, three 90-id read chunks and
    // fourteen-row insert chunks; crucially it does not scale at 5+ reads/pair.
    expect(queries.length).toBeLessThanOrEqual(40);
  });

  it("leaves a done round and valid partial wave when a later insert chunk fails", async () => {
    const ctx = await makeProject("Auto Interrupted Wave", { resampleRatio: 1 });
    await makeRater("aiw-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId, "rating", CASCADE_CONFIG);
    await addCascadeWavePairs(ctx, roundId, 40);
    const triggerName = `fail_auto_wave_${roundId.replaceAll("-", "")}`;
    await env.DB.prepare(`
      CREATE TRIGGER "${triggerName}"
      BEFORE INSERT ON "assignments"
      WHEN "new"."kind" = 'resample' AND (
        SELECT COUNT(*) FROM "assignments" AS "existing"
        INNER JOIN "pairs" ON "pairs"."id" = "existing"."pair_id"
        WHERE "pairs"."round_id" = '${roundId}' AND "existing"."kind" = 'resample'
      ) >= 14
      BEGIN
        SELECT RAISE(ABORT, 'forced later resample chunk failure');
      END
    `).run();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(syncRoundStatus(db, roundId)).resolves.toBeUndefined();
      expect(await roundStatus(roundId)).toBe("done");
      const rows = await resampleAssignmentsForRound(roundId);
      // The first fourteen-row INSERT committed; the failing statement is
      // atomic, so it cannot leave a partial second chunk or duplicate rows.
      expect(rows).toHaveLength(14);
      expect(new Set(rows.map((row) => row.pairId)).size).toBe(14);
      expect(rows.every((row) => row.seq === 1 && row.status === "assigned")).toBe(true);
      const pairRows = await db
        .select({ status: pairs.status })
        .from(pairs)
        .where(eq(pairs.roundId, roundId));
      expect(pairRows.every((row) => row.status === "finalized")).toBe(true);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
      await env.DB.prepare(`DROP TRIGGER IF EXISTS "${triggerName}"`).run();
    }
  });

  it("contains automatic resample failures without breaking the done transition", async () => {
    const ctx = await makeProject("Auto Failure", { resampleRatio: 1 });
    await makeRater("af-c", ctx.projectId);
    const roundId = await makeRound(ctx.projectId, "rating", CASCADE_CONFIG);
    const pairId = await addPair(ctx, roundId, "af1", 1);
    await finalizeAddedPair(pairId);
    await addRouting(pairId, roundId, "finalize_single");
    const triggerName = `fail_auto_resample_${pairId.replaceAll("-", "")}`;
    await env.DB.prepare(`
      CREATE TRIGGER "${triggerName}"
      BEFORE INSERT ON "assignments"
      WHEN "new"."kind" = 'resample' AND "new"."pair_id" = '${pairId}'
      BEGIN
        SELECT RAISE(ABORT, 'forced automatic resample failure');
      END
    `).run();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(syncRoundStatus(db, roundId)).resolves.toBeUndefined();
      expect(await roundStatus(roundId)).toBe("done");
      expect(error).toHaveBeenCalled();
      expect(await resampleAssignmentsForRound(roundId)).toHaveLength(0);
    } finally {
      error.mockRestore();
      await env.DB.prepare(`DROP TRIGGER IF EXISTS "${triggerName}"`).run();
    }
  });
});

describe("parseQcConfig — resampleRatio", () => {
  it("defaults to 0.10 and parses in-range overrides", () => {
    expect(parseQcConfig("{}").resampleRatio).toBe(0.1);
    expect(parseQcConfig("not json").resampleRatio).toBe(0.1);
    expect(parseQcConfig(JSON.stringify({ resampleRatio: 0.5 })).resampleRatio).toBe(0.5);
    expect(parseQcConfig(JSON.stringify({ resampleRatio: 1 })).resampleRatio).toBe(1);
  });

  it("ignores out-of-range or wrongly-typed values", () => {
    expect(parseQcConfig(JSON.stringify({ resampleRatio: 2 })).resampleRatio).toBe(0.1);
    expect(parseQcConfig(JSON.stringify({ resampleRatio: -0.1 })).resampleRatio).toBe(0.1);
    expect(parseQcConfig(JSON.stringify({ resampleRatio: "0.5" })).resampleRatio).toBe(0.1);
  });
});
