import { applyD1Migrations, env, testPasswordHasher, createDb, app } from "./helpers";
import type { Env } from "./helpers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  evalRounds,
  goldLabels,
  judgments,
  llmCascadeRoutings,
  llmJobs,
  pairs,
  queries,
} from "../src/db/schema";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_LLM_CONFIG_ID,
  DEMO_LLM_CONFIG_PRO_ID,
  DEMO_PASSWORD,
  DEMO_PROJECT_ID,
  DEMO_QUERY_SET_BENCHMARK_ID,
  DEMO_ROUND_4_ID,
  DEMO_ROUND_5_ID,
} from "../src/demo/constants";
import { seedDemoData } from "../src/demo/seed";

const BASE = "http://example.com";

async function loginDemoAdmin(): Promise<string> {
  const res = await app.request(
    `${BASE}/api/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: DEMO_ADMIN_EMAIL,
        password: DEMO_PASSWORD,
      }),
    },
    env as Env,
  );
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0];
}

describe("demo seed cascade rounds", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("seeds two cascade rounds with routing-derived votes and labels", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, testPasswordHasher);

    for (const [roundId, single, escalate, resolvedArb, pendingArb] of [
      [DEMO_ROUND_4_ID, 27, 12, 2, 0],
      [DEMO_ROUND_5_ID, 27, 12, 1, 1],
    ] as const) {
      const round = (
        await db.select().from(evalRounds).where(eq(evalRounds.id, roundId))
      )[0];
      const config = JSON.parse(round.config);
      expect(config.judging.mode).toBe("llm_cascade");
      expect(config.judging.llm_config_ids).toEqual([
        DEMO_LLM_CONFIG_ID,
        DEMO_LLM_CONFIG_PRO_ID,
      ]);
      expect(round.querySetId).toBe(DEMO_QUERY_SET_BENCHMARK_ID);

      const roundPairs = await db
        .select()
        .from(pairs)
        .where(eq(pairs.roundId, roundId));
      const routings = await db
        .select()
        .from(llmCascadeRoutings)
        .where(eq(llmCascadeRoutings.roundId, roundId));
      expect(roundPairs).toHaveLength(39);
      expect(routings).toHaveLength(39);
      expect(
        routings.filter((r) => r.decision === "finalize_single"),
      ).toHaveLength(single);
      expect(
        routings.filter((r) => r.decision === "escalate"),
      ).toHaveLength(escalate);

      const byPair = new Map(routings.map((r) => [r.pairId, r]));
      for (const pair of roundPairs) {
        const routing = byPair.get(pair.id);
        expect(routing).toBeTruthy();
        const triggers = JSON.parse(routing!.triggers) as string[];
        const votes = await db
          .select()
          .from(judgments)
          .where(
            and(
              eq(judgments.pairId, pair.id),
              eq(judgments.source, "llm"),
            ),
          );
        const jobs = await db
          .select()
          .from(llmJobs)
          .where(eq(llmJobs.pairId, pair.id));
        if (routing!.decision === "finalize_single") {
          expect(triggers).toEqual([]);
          expect(votes).toHaveLength(1);
        } else {
          expect(triggers).toHaveLength(1);
          expect(votes).toHaveLength(2);
        }
        expect(jobs).toHaveLength(votes.length);
        expect(jobs.every((job) => job.status === "success")).toBe(true);
      }

      // Every finalized pair has exactly one active label; a pending
      // arbitration pair has none. Labels created by this round are v1.
      const labels = await db
        .select()
        .from(goldLabels)
        .where(
          and(
            eq(goldLabels.projectId, DEMO_PROJECT_ID),
            eq(goldLabels.active, 1),
          ),
        );
      const labelKeys = new Set(
        labels.map((l) => `${l.queryId}:${l.productId}`),
      );
      const roundLabels = labels.filter((label) =>
        roundPairs.some(
          (pair) =>
            pair.queryId === label.queryId &&
            pair.productId === label.productId,
        ),
      );
      const finalized = roundPairs.filter((p) => p.status === "finalized");
      expect(finalized).toHaveLength(39 - pendingArb);
      expect(roundLabels).toHaveLength(finalized.length);
      expect(roundLabels.every((label) => label.version === 1)).toBe(true);
      expect(
        roundLabels.filter((label) => label.source === "llm"),
      ).toHaveLength(single + escalate - resolvedArb - pendingArb);
      expect(
        roundLabels.filter((label) => label.source === "arbitration"),
      ).toHaveLength(resolvedArb);
      for (const pair of finalized) {
        expect(labelKeys.has(`${pair.queryId}:${pair.productId}`)).toBe(true);
      }

      const pending = roundPairs.filter((pair) => pair.status === "arbitration");
      expect(pending).toHaveLength(pendingArb);
      for (const pair of pending) {
        expect(labelKeys.has(`${pair.queryId}:${pair.productId}`)).toBe(false);
        const votes = await db
          .select()
          .from(judgments)
          .where(
            and(
              eq(judgments.pairId, pair.id),
              eq(judgments.source, "llm"),
            ),
          );
        expect(votes).toHaveLength(2);
      }
    }

    // The benchmark set is referenced by exactly two rounds.
    const referencing = await db
      .select()
      .from(evalRounds)
      .where(eq(evalRounds.querySetId, DEMO_QUERY_SET_BENCHMARK_ID));
    expect(referencing).toHaveLength(2);
  });

  it("keeps audit-triggered pairs agreeing and slice categories truthful", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, testPasswordHasher);

    for (const roundId of [DEMO_ROUND_4_ID, DEMO_ROUND_5_ID]) {
      const round = (
        await db.select().from(evalRounds).where(eq(evalRounds.id, roundId))
      )[0];
      const sliceCategories = new Set<string>(
        JSON.parse(round.config).judging.routing.slice_categories,
      );
      expect(sliceCategories.size).toBeGreaterThan(0);

      const routings = await db
        .select()
        .from(llmCascadeRoutings)
        .where(eq(llmCascadeRoutings.roundId, roundId));
      expect(
        routings.filter((r) => r.decision === "finalize_single"),
      ).toHaveLength(27);
      expect(
        routings.filter((r) => r.decision === "escalate"),
      ).toHaveLength(12);
      expect(
        routings.filter((r) =>
          (JSON.parse(r.triggers) as string[]).includes("audit"),
        ),
      ).toHaveLength(1);
      expect(
        routings.filter((r) =>
          (JSON.parse(r.triggers) as string[]).includes("confidence"),
        ),
      ).toHaveLength(2);
      expect(
        routings.filter((r) =>
          (JSON.parse(r.triggers) as string[]).includes("slice"),
        ),
      ).toHaveLength(9);

      for (const routing of routings) {
        const triggers = JSON.parse(routing.triggers) as string[];
        const votes = await db
          .select({ grade: judgments.grade })
          .from(judgments)
          .where(
            and(
              eq(judgments.pairId, routing.pairId),
              eq(judgments.source, "llm"),
            ),
          );
        if (triggers.includes("audit")) {
          expect(votes).toHaveLength(2);
          expect(votes[0].grade).toBe(votes[1].grade);
        }
        if (triggers.includes("slice")) {
          const pair = (
            await db.select().from(pairs).where(eq(pairs.id, routing.pairId))
          )[0];
          const query = (
            await db.select().from(queries).where(eq(queries.id, pair.queryId))
          )[0];
          expect(sliceCategories.has(query.category!)).toBe(true);
        }
      }

      // The reverse must hold too: production routes EVERY pair whose
      // category is in slice_categories, not just the rows we sampled.
      const roundPairs = await db
        .select()
        .from(pairs)
        .where(eq(pairs.roundId, roundId));
      const routingByPair = new Map(
        routings.map((routing) => [routing.pairId, routing]),
      );
      for (const pair of roundPairs) {
        const query = (
          await db.select().from(queries).where(eq(queries.id, pair.queryId))
        )[0];
        if (!sliceCategories.has(query.category!)) continue;
        const triggers = JSON.parse(
          routingByPair.get(pair.id)!.triggers,
        ) as string[];
        expect(triggers).toContain("slice");
      }
    }
  });

  it("serves cascade reports, calibration and query-set references through the API", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, testPasswordHasher);
    const cookie = await loginDemoAdmin();
    const headers = { cookie };

    const routing = await app.request(
      `${BASE}/api/rounds/${DEMO_ROUND_5_ID}/routing-report`,
      { headers },
      env as Env,
    );
    expect(routing.status).toBe(200);
    const report = await routing.json<{
      mode: string;
      total_pairs: number;
      single_vote: number;
      escalated: number;
      two_vote: number;
      triggers: Record<string, number>;
      second_vote_agreement_rate: number;
      audit_disagreement_rate: number;
      token_savings: number;
    }>();
    expect(report.mode).toBe("llm_cascade");
    expect(report.total_pairs).toBe(39);
    expect(report.single_vote).toBe(27);
    expect(report.escalated).toBe(12);
    expect(report.two_vote).toBe(12);
    expect(report.triggers).toEqual({ confidence: 2, slice: 9, audit: 1 });
    expect(report.second_vote_agreement_rate).toBeCloseTo(10 / 12);
    expect(report.audit_disagreement_rate).toBe(0);
    expect(report.token_savings).toBeCloseTo(27 / 39);

    const round4Routing = await app.request(
      `${BASE}/api/rounds/${DEMO_ROUND_4_ID}/routing-report`,
      { headers },
      env as Env,
    );
    expect(round4Routing.status).toBe(200);
    const report4 = await round4Routing.json<{
      single_vote: number;
      escalated: number;
      triggers: Record<string, number>;
      second_vote_agreement_rate: number;
      audit_disagreement_rate: number;
      token_savings: number;
    }>();
    expect(report4.single_vote).toBe(27);
    expect(report4.escalated).toBe(12);
    expect(report4.triggers).toEqual({ confidence: 2, slice: 9, audit: 1 });
    expect(report4.second_vote_agreement_rate).toBeCloseTo(10 / 12);
    expect(report4.audit_disagreement_rate).toBe(0);
    expect(report4.token_savings).toBeCloseTo(27 / 39);

    const metrics = await app.request(
      `${BASE}/api/rounds/${DEMO_ROUND_5_ID}/metrics`,
      { headers },
      env as Env,
    );
    expect(metrics.status).toBe(200);
    const metricsBody = await metrics.json<{
      total_pairs: number;
      graded_pairs: number;
      coverage: {
        reused: number;
        human_agreed: number;
        human_llm: number;
        llm: number;
        arbitration: number;
      };
    }>();
    expect(metricsBody.total_pairs).toBe(39);
    expect(metricsBody.graded_pairs).toBe(38);
    expect(metricsBody.coverage.llm).toBe(37);
    expect(metricsBody.coverage.arbitration).toBe(1);
    expect(
      metricsBody.coverage.reused +
        metricsBody.coverage.human_agreed +
        metricsBody.coverage.human_llm +
        metricsBody.coverage.llm +
        metricsBody.coverage.arbitration,
    ).toBe(metricsBody.graded_pairs);

    const sets = await app.request(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}/query-sets`,
      { headers },
      env as Env,
    );
    const benchmark = (
      await sets.json<{
        sets: Array<{ id: string; referenced_rounds: number }>;
      }>()
    ).sets.find((s) => s.id === DEMO_QUERY_SET_BENCHMARK_ID);
    expect(benchmark).toBeDefined();
    expect(benchmark!.referenced_rounds).toBe(2);

    const configs = await app.request(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}/llm-configs`,
      { headers },
      env as Env,
    );
    expect((await configs.json<{ configs: unknown[] }>()).configs).toHaveLength(2);

    const calibrations = await app.request(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}/llm-calibrations`,
      { headers },
      env as Env,
    );
    const runs = (
      await calibrations.json<{
        runs: Array<{
          status: string;
          confidence_gate: number;
          kappa: number | null;
          ece: number | null;
        }>;
      }>()
    ).runs;
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(run.status).toBe("done");
      expect(run.confidence_gate).toBe(1);
      expect(run.kappa).not.toBeNull();
      expect(run.ece).not.toBeNull();
    }
  });
});
