import { SELF, applyD1Migrations, env, testPasswordHasher, createDb } from "./helpers";
import type { Env } from "./helpers";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import {
  DEMO_ADMIN_USER_ID,
  DEMO_PROJECT_ID,
  DEMO_ROUND_1_ID,
  DEMO_ROUND_2_ID,
  DEMO_ROUND_3_ID,
  DEMO_ROUND_4_ID,
  DEMO_ROUND_5_ID,
  DEMO_TENANT_ID,
} from "../src/demo/constants";
import { seedDemoData } from "../src/demo/seed";

const BASE = "http://example.com";

interface MetricsBody {
  round_id: string;
  graded_pairs: number;
  total_pairs: number;
  overall: {
    ndcg: Record<string, number | null>;
    precision: Record<string, number | null>;
    mrr: Record<string, number | null>;
  };
  coverage: {
    reused: number;
    human_agreed: number;
    human_llm: number;
    llm: number;
    arbitration: number;
    resample_overturns: number;
  };
}

let cookie = "";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);
  const token = await createSession(env.SESSIONS, {
    userId: DEMO_ADMIN_USER_ID,
    tenantId: DEMO_TENANT_ID,
  });
  cookie = `re_session=${token}`;
});

async function metrics(roundId: string): Promise<MetricsBody> {
  const res = await SELF.fetch(`${BASE}/api/rounds/${roundId}/metrics?k=10`, {
    headers: { cookie },
  });
  expect(res.status).toBe(200);
  return (await res.json()) as MetricsBody;
}

describe("demo seed metrics", () => {
  it("computes the R1 human baseline from real grades", async () => {
    const body = await metrics(DEMO_ROUND_1_ID);
    expect(body.graded_pairs).toBe(100);
    expect(body.total_pairs).toBe(100);
    // Landing's 0.612 / 0.74 / 0.69 triple is infeasible with the fixed
    // frequencies and four grade levels; spec §7.7 keeps precision/MRR and
    // accepts the closest achievable NDCG.
    expect(Math.abs(body.overall.ndcg["10"]! - 0.6233)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(body.overall.precision["10"]! - 0.7382)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(body.overall.mrr["10"]! - 0.6908)).toBeLessThanOrEqual(0.002);
    expect(body.coverage.human_agreed).toBe(80);
    expect(body.coverage.arbitration).toBe(20);
    expect(body.coverage.reused).toBe(0);
  });

  it("computes R2 human+AI and R3 AI panel metrics from real votes", async () => {
    const r2 = await metrics(DEMO_ROUND_2_ID);
    const r3 = await metrics(DEMO_ROUND_3_ID);
    expect(r2.graded_pairs).toBe(100);
    expect(r3.graded_pairs).toBe(100);
    // The Landing hero board forces q1 top4 to 3/2/1/0, which caps R2's
    // NDCG target; spec §7.7 records the actual values.
    expect(Math.abs(r2.overall.ndcg["10"]! - 0.7197)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r2.overall.precision["10"]! - 0.8103)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r2.overall.mrr["10"]! - 0.7194)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r3.overall.ndcg["10"]! - 0.73)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r3.overall.precision["10"]! - 0.8211)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r3.overall.mrr["10"]! - 0.73)).toBeLessThanOrEqual(0.002);
    expect(r3.overall.ndcg["10"]!).toBeGreaterThan(r2.overall.ndcg["10"]!);
    expect(r3.overall.precision["10"]!).toBeGreaterThan(r2.overall.precision["10"]!);
    expect(r3.overall.mrr["10"]!).toBeGreaterThan(r2.overall.mrr["10"]!);
  });

  it("computes R4 and R5 cascade metrics", async () => {
    const r4 = await metrics(DEMO_ROUND_4_ID);
    const r5 = await metrics(DEMO_ROUND_5_ID);
    expect(r4.graded_pairs).toBe(100);
    expect(r5.graded_pairs).toBe(99);
    expect(Math.abs(r4.overall.ndcg["10"]! - 0.75)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r4.overall.precision["10"]! - 0.8294)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r4.overall.mrr["10"]! - 0.7394)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r5.overall.ndcg["10"]! - 0.827)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r5.overall.precision["10"]! - 0.8359)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r5.overall.mrr["10"]! - 0.8824)).toBeLessThanOrEqual(0.002);
    expect(r5.overall.ndcg["10"]!).toBeGreaterThan(r4.overall.ndcg["10"]!);
    expect(r5.overall.precision["10"]!).toBeGreaterThan(r4.overall.precision["10"]!);
    expect(r5.overall.mrr["10"]!).toBeGreaterThan(r4.overall.mrr["10"]!);
    expect(r4.coverage.resample_overturns).toBe(1);
    expect(r5.coverage.resample_overturns).toBe(0);
  });

  it("shows one long-tail query declining ~2% while every other query rises", async () => {
    const res = await SELF.fetch(
      `${BASE}/api/rounds/${DEMO_ROUND_4_ID}/compare/${DEMO_ROUND_5_ID}?k=10`,
      { headers: { cookie } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      per_query: Array<{ query_text: string; a: number | null; b: number | null; delta: number | null }>;
    };
    const q3 = body.per_query.find((row) => row.query_text === "适合小耳道的无线耳机");
    expect(q3?.delta).not.toBeNull();
    expect(q3!.delta!).toBeLessThan(0);
    expect(q3!.delta!).toBeGreaterThan(-0.03);
    for (const row of body.per_query) {
      if (row === q3) continue;
      expect(row.delta).not.toBeNull();
      expect(row.delta!).toBeGreaterThanOrEqual(0);
    }
  });

  it("exposes routing economics, query-set references and performance", async () => {
    for (const [roundId, single, escalated, savings, triggers] of [
      [DEMO_ROUND_4_ID, 49, 21, 0.49, { slice: 10, confidence: 4, audit: 7 }],
      [DEMO_ROUND_5_ID, 42, 18, 0.42, { slice: 10, confidence: 2, audit: 6 }],
    ] as const) {
      const res = await SELF.fetch(`${BASE}/api/rounds/${roundId}/routing-report`, {
        headers: { cookie },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        total_pairs: number;
        single_vote: number;
        escalated: number;
        triggers: Record<string, number>;
        token_savings: number;
        second_vote_agreement_rate: number | null;
      };
      expect(body.total_pairs).toBe(100);
      expect(body.single_vote).toBe(single);
      expect(body.escalated).toBe(escalated);
      expect(body.triggers).toEqual(triggers);
      expect(body.token_savings).toBeCloseTo(savings);
      expect(body.second_vote_agreement_rate).not.toBeNull();
    }

    const setsRes = await SELF.fetch(`${BASE}/api/projects/${DEMO_PROJECT_ID}/query-sets`, {
      headers: { cookie },
    });
    const setsBody = (await setsRes.json()) as {
      sets: Array<{ id: string; referenced_rounds: number }>;
    };
    expect(setsBody.sets).toHaveLength(1);
    expect(setsBody.sets[0].referenced_rounds).toBe(6);

    const perfRes = await SELF.fetch(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}/performance`,
      { headers: { cookie } },
    );
    expect(perfRes.status).toBe(200);
    const perf = (await perfRes.json()) as {
      raters: unknown[];
      arbitrators: unknown[];
      llm_judges: unknown[];
    };
    expect(perf.raters.length).toBeGreaterThan(0);
    expect(perf.arbitrators.length).toBeGreaterThan(0);
    expect(perf.llm_judges.length).toBeGreaterThan(0);
  });
});
