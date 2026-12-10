import { SELF, applyD1Migrations, env, testPasswordHasher, createDb } from "./helpers";
import type { Env } from "./helpers";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import {
  DEMO_ADMIN_USER_ID,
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
    expect(Math.abs(r5.overall.ndcg["10"]! - 0.803)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r5.overall.precision["10"]! - 0.8359)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(r5.overall.mrr["10"]! - 0.75)).toBeLessThanOrEqual(0.002);
    expect(r5.overall.ndcg["10"]!).toBeGreaterThan(r4.overall.ndcg["10"]!);
    expect(r5.overall.precision["10"]!).toBeGreaterThan(r4.overall.precision["10"]!);
    expect(r5.overall.mrr["10"]!).toBeGreaterThan(r4.overall.mrr["10"]!);
    expect(r4.coverage.resample_overturns).toBe(1);
    expect(r5.coverage.resample_overturns).toBe(0);
  });
});
