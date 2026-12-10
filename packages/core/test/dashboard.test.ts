import { SELF, applyD1Migrations, createDb, env, testPasswordHasher } from "./helpers";
import type { Env } from "./helpers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import { evalRounds } from "../src/db/schema";
import { computeDashboardHealth } from "../src/dashboard/health";
import {
  DEMO_ADMIN_USER_ID,
  DEMO_PROJECT_ID,
  DEMO_RATER_USER_ID,
  DEMO_ROUND_1_ID,
  DEMO_ROUND_3_ID,
  DEMO_ROUND_5_ID,
  DEMO_TENANT_ID,
} from "../src/demo/constants";
import { seedDemoData } from "../src/demo/seed";

const BASE = "http://example.com";

let adminCookie: string;
let raterCookie: string;

async function dashboard(cookie: string, projectId = DEMO_PROJECT_ID): Promise<Response> {
  return SELF.fetch(`${BASE}/api/projects/${projectId}/dashboard`, {
    headers: { cookie },
  });
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);

  const adminToken = await createSession(env.SESSIONS, {
    userId: DEMO_ADMIN_USER_ID,
    tenantId: DEMO_TENANT_ID,
  });
  adminCookie = `re_session=${adminToken}`;

  const raterToken = await createSession(env.SESSIONS, {
    userId: DEMO_RATER_USER_ID,
    tenantId: DEMO_TENANT_ID,
  });
  raterCookie = `re_session=${raterToken}`;
});

describe("dashboard aggregate API", () => {
  it("returns rounds, focus round, health signals and LLM configs in one call", async () => {
    const res = await dashboard(adminCookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rounds: Array<{ id: string; judging?: unknown }>;
      focus_round_id: string | null;
      health: {
        agreement: { rate: number | null; agreed: number; judged: number };
        llm: {
          pairs: number;
          agreed: number;
          agreementRate: number | null;
          kappa: number | null;
        } | null;
        golden: { accuracy: number | null; correct: number; served: number };
        routing: {
          total: number;
          escalated: number;
          rate: number | null;
          token_savings: number | null;
          two_vote: number;
          second_vote_agreed: number;
          second_vote_agreement_rate: number | null;
        } | null;
      };
      llm_configs: Array<{ id: string; name: string; enabled: boolean }>;
    };

    expect(body.rounds).toHaveLength(6);
    expect(body.rounds[0]).toHaveProperty("judging");
    expect(body.focus_round_id).toBe(DEMO_ROUND_5_ID);
    expect(body.llm_configs).toHaveLength(2);

    expect(body.health.agreement.judged).toBeGreaterThanOrEqual(0);
    expect(body.health.agreement.rate === null || body.health.agreement.rate >= 0).toBe(true);
    expect(body.health.golden).toEqual({ served: 6, correct: 6, accuracy: 1 });
    expect(body.health.routing).not.toBeNull();
    expect(body.health.routing!.total).toBe(100);
    expect(body.health.routing!.escalated).toBe(18);
    expect(body.health.routing!.rate).toBeCloseTo(0.18);
    expect(body.health.routing!.token_savings).toBeCloseTo(0.42);
    expect(body.health.routing!.two_vote).toBe(18);
    expect(body.health.routing!.second_vote_agreed).toBe(17);
    expect(body.health.routing!.second_vote_agreement_rate).toBeCloseTo(17 / 18);
    expect(body.health.llm).toEqual({
      pairs: 18,
      agreed: 17,
      agreementRate: 17 / 18,
      kappa: expect.any(Number),
    });
  });

  it("computes agreement and golden accuracy from a double-judged human round", async () => {
    const db = createDb(env as Env);
    const round = (
      await db
        .select()
        .from(evalRounds)
        .where(eq(evalRounds.id, DEMO_ROUND_1_ID))
        .limit(1)
    )[0]!;
    const health = await computeDashboardHealth(db, round);

    expect(health.agreement.judged).toBe(100);
    expect(health.agreement.agreed).toBe(80);
    expect(health.agreement.rate).toBeCloseTo(0.8);
    expect(health.golden).toEqual({ served: 10, correct: 9, accuracy: 0.9 });
    expect(health.llm).toBeNull();
    expect(health.routing).toBeNull();
  });

  it("derives LLM double-vote health for a panel round", async () => {
    const db = createDb(env as Env);
    const round = (
      await db
        .select()
        .from(evalRounds)
        .where(eq(evalRounds.id, DEMO_ROUND_3_ID))
        .limit(1)
    )[0]!;
    const health = await computeDashboardHealth(db, round);

    expect(health.agreement.judged).toBe(0);
    expect(health.llm!.pairs).toBe(20);
    expect(health.llm!.agreed).toBe(16);
    expect(health.llm!.agreementRate).toBeCloseTo(0.8);
    expect(health.routing).toBeNull();
  });

  it("forbids raters from the management dashboard aggregate", async () => {
    const res = await dashboard(raterCookie);
    expect(res.status).toBe(403);
  });

  it("returns 404 for a project outside the tenant", async () => {
    const res = await dashboard(adminCookie, "missing-project");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});
