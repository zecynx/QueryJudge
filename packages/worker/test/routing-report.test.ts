/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  judgments,
  llmCascadeRoutings,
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

/** Exact-second time base so created_at round-trips (unixepoch seconds)
 * are assertion-safe. */
const T0 = Date.UTC(2026, 10, 20, 12, 0, 0);
const at = (hours: number): Date => new Date(T0 + hours * 3_600_000);

const CASCADE_CONFIG = JSON.stringify({
  judging: { mode: "llm_cascade", llm_config_ids: ["primary", "secondary"] },
});
const HUMAN_CONFIG = JSON.stringify({});

let db: DrizzleDb;
let tenantId = "";
let otherTenantId = "";

let mixedRoundId = "";
let zeroRoundId = "";
let allSingleRoundId = "";
let midEscalationRoundId = "";
let humanRoundId = "";
let panelRoundId = "";

let pmCookie = "";
let adminCookie = "";
let raterCookie = "";
let arbitratorCookie = "";
let outsiderCookie = ""; // PM of another tenant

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
  const token = await createSession(env.SESSIONS, {
    userId,
    tenantId: forTenant,
  });
  return { userId, cookie: `re_session=${token}` };
}

async function makeProject(
  name: string,
): Promise<{ projectId: string; queryId: string }> {
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name });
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
  config: string,
  createdAt = at(0),
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id,
    projectId,
    name,
    status: "rating",
    config,
    createdAt,
  });
  return id;
}

async function makePair(
  projectId: string,
  roundId: string,
  queryId: string,
  rank: number,
): Promise<string> {
  const productId = `product-${rank}-${crypto.randomUUID()}`;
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

async function addRouting(
  pairId: string,
  roundId: string,
  decision: "finalize_single" | "escalate",
  triggers: string[],
  note: string | null = null,
): Promise<void> {
  await db.insert(llmCascadeRoutings).values({
    id: crypto.randomUUID(),
    pairId,
    roundId,
    decision,
    triggers: JSON.stringify(triggers),
    primaryConfidence: 0.5,
    secondaryJobId: decision === "escalate" ? crypto.randomUUID() : null,
    note,
  });
}

function fetchReport(roundId: string, cookie?: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/rounds/${roundId}/routing-report`, {
    headers: cookie ? { cookie } : {},
  });
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Routing Tenant" });
  otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Routing Other" });

  pmCookie = (
    await makeUser("pm@example.com", "Pat PM", "project_manager", tenantId)
  ).cookie;
  adminCookie = (
    await makeUser("admin@example.com", "Ada Admin", "tenant_admin", tenantId)
  ).cookie;
  raterCookie = (
    await makeUser("rater@example.com", "Ray Rater", "rater", tenantId)
  ).cookie;
  arbitratorCookie = (
    await makeUser("arb@example.com", "Ari Arbitrator", "arbitrator", tenantId)
  ).cookie;
  outsiderCookie = (
    await makeUser(
      "outsider@example.com",
      "Olive Outsider",
      "project_manager",
      otherTenantId,
    )
  ).cookie;

  // --- Mixed cascade round ------------------------------------------------
  // p1/p2 single votes, p3/p4/p5 escalated (two votes each), p6 an
  // escalation downgraded because the secondary config was unavailable.
  const mixed = await makeProject("routing-mixed");
  mixedRoundId = await makeRound(mixed.projectId, "mixed", CASCADE_CONFIG);

  const p1 = await makePair(mixed.projectId, mixedRoundId, mixed.queryId, 1);
  await addRouting(p1, mixedRoundId, "finalize_single", []);
  await addLlmVote(p1, 1, at(1));

  const p2 = await makePair(mixed.projectId, mixedRoundId, mixed.queryId, 2);
  await addRouting(p2, mixedRoundId, "finalize_single", []);
  await addLlmVote(p2, 2, at(2));

  const p3 = await makePair(mixed.projectId, mixedRoundId, mixed.queryId, 3);
  await addRouting(p3, mixedRoundId, "escalate", ["confidence"]);
  await addLlmVote(p3, 2, at(3));
  await addLlmVote(p3, 2, at(4));

  const p4 = await makePair(mixed.projectId, mixedRoundId, mixed.queryId, 4);
  await addRouting(p4, mixedRoundId, "escalate", ["audit", "confidence"]);
  await addLlmVote(p4, 1, at(5));
  await addLlmVote(p4, 3, at(6));

  const p5 = await makePair(mixed.projectId, mixedRoundId, mixed.queryId, 5);
  await addRouting(p5, mixedRoundId, "escalate", ["audit", "slice"]);
  await addLlmVote(p5, 3, at(7));
  await addLlmVote(p5, 3, at(8));

  const p6 = await makePair(mixed.projectId, mixedRoundId, mixed.queryId, 6);
  await addRouting(p6, mixedRoundId, "finalize_single", ["confidence"], "secondary_unavailable");
  await addLlmVote(p6, 0, at(9));

  // --- Zero-state cascade round ------------------------------------------
  const zero = await makeProject("routing-zero");
  zeroRoundId = await makeRound(zero.projectId, "zero", CASCADE_CONFIG);

  // --- All-single cascade round (rates have no denominator) ---------------
  const single = await makeProject("routing-single");
  allSingleRoundId = await makeRound(
    single.projectId,
    "single",
    CASCADE_CONFIG,
  );
  const s1 = await makePair(single.projectId, allSingleRoundId, single.queryId, 1);
  await addRouting(s1, allSingleRoundId, "finalize_single", []);
  await addLlmVote(s1, 2, at(1));

  // --- Mid-escalation: triggered, but the secondary ballot has not landed.
  const mid = await makeProject("routing-mid-escalation");
  midEscalationRoundId = await makeRound(mid.projectId, "mid-escalation", CASCADE_CONFIG);
  const pendingSecondary = await makePair(
    mid.projectId,
    midEscalationRoundId,
    mid.queryId,
    1,
  );
  await addRouting(pendingSecondary, midEscalationRoundId, "escalate", ["confidence"]);
  await addLlmVote(pendingSecondary, 2, at(1));

  // --- Non-cascade rounds -------------------------------------------------
  const human = await makeProject("routing-human");
  humanRoundId = await makeRound(human.projectId, "human", HUMAN_CONFIG);

  const panel = await makeProject("routing-panel");
  panelRoundId = await makeRound(
    panel.projectId,
    "panel",
    JSON.stringify({ judging: { mode: "llm_panel", llm_config_ids: ["a"] } }),
  );
});

describe("GET /api/rounds/:id/routing-report", () => {
  it("returns the cascade report with decision, trigger and rate counts", async () => {
    const res = await fetchReport(mixedRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();

    expect(Object.keys(body).sort()).toEqual(
      [
        "mode",
        "total_pairs",
        "single_vote",
        "two_vote",
        "escalated",
        "triggers",
        "second_vote_agreement_rate",
        "audit_disagreement_rate",
        "secondary_unavailable",
        "token_savings",
      ].sort(),
    );

    expect(body).toEqual({
      mode: "llm_cascade",
      total_pairs: 6,
      // p1/p2 plus the downgraded p6.
      single_vote: 3,
      // p3/p4/p5 actually routed to a second vote.
      two_vote: 3,
      // Every routing row that hit at least one trigger, including the
      // downgraded p6.
      escalated: 4,
      triggers: { confidence: 3, slice: 1, audit: 2 },
      // Escalated pairs with two votes: p3 agree, p4 disagree, p5 agree.
      second_vote_agreement_rate: 2 / 3,
      // Audit-triggered escalated pairs with two votes: p4 disagree, p5 agree.
      audit_disagreement_rate: 1 / 2,
      secondary_unavailable: 1,
      token_savings: 3 / 6,
    });
  });

  it("allows tenant_admin", async () => {
    const res = await fetchReport(mixedRoundId, adminCookie);
    expect(res.status).toBe(200);
  });

  it("rejects raters and arbitrators with 403", async () => {
    for (const cookie of [raterCookie, arbitratorCookie]) {
      const res = await fetchReport(mixedRoundId, cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
    }
  });

  it("returns 404 for a cross-tenant PM", async () => {
    const res = await fetchReport(mixedRoundId, outsiderCookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("returns 404 not_cascade_round for human and llm_panel rounds", async () => {
    for (const roundId of [humanRoundId, panelRoundId]) {
      const res = await fetchReport(roundId, pmCookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_cascade_round" });
    }
  });

  it("does not count an in-flight escalation as a two-vote finalization", async () => {
    const res = await fetchReport(midEscalationRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      total_pairs: 1,
      single_vote: 0,
      escalated: 1,
      two_vote: 0,
      second_vote_agreement_rate: null,
    });
  });

  it("returns null rates and token savings for a cascade round with no pairs", async () => {
    const res = await fetchReport(zeroRoundId, pmCookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mode: "llm_cascade",
      total_pairs: 0,
      single_vote: 0,
      two_vote: 0,
      escalated: 0,
      triggers: { confidence: 0, slice: 0, audit: 0 },
      second_vote_agreement_rate: null,
      audit_disagreement_rate: null,
      secondary_unavailable: 0,
      token_savings: null,
    });
  });

  it("returns null rates when no escalated pair has a second vote", async () => {
    const res = await fetchReport(allSingleRoundId, pmCookie);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body.single_vote).toBe(1);
    expect(body.two_vote).toBe(0);
    expect(body.escalated).toBe(0);
    expect(body.second_vote_agreement_rate).toBeNull();
    expect(body.audit_disagreement_rate).toBeNull();
    expect(body.token_savings).toBe(1);
  });
});
