import { SELF, applyD1Migrations, env, testPasswordHasher, createDb } from "./helpers";
import type { Env } from "./helpers";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import {
  DEMO_ADMIN_USER_ID,
  DEMO_ROUND_1_ID,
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
});
