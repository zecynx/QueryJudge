/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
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
  DEMO_LLM_CONFIG_ID,
  DEMO_LLM_CONFIG_PRO_ID,
  DEMO_PROJECT_ID,
  DEMO_QUERY_SET_BENCHMARK_ID,
  DEMO_ROUND_4_ID,
  DEMO_ROUND_5_ID,
} from "../src/demo/constants";
import { seedDemoData } from "../src/demo/seed";
import type { Env } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

describe("demo seed cascade rounds", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("seeds two cascade rounds with routing-derived votes and labels", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db);

    for (const [roundId, single, escalate, resolvedArb, pendingArb] of [
      [DEMO_ROUND_4_ID, 31, 8, 2, 0],
      [DEMO_ROUND_5_ID, 29, 10, 1, 1],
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
    await seedDemoData(db);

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
      expect(routings.filter((r) => r.decision === "finalize_single")).toHaveLength(
        roundId === DEMO_ROUND_4_ID ? 31 : 29,
      );
      expect(routings.filter((r) => r.decision === "escalate")).toHaveLength(
        roundId === DEMO_ROUND_4_ID ? 8 : 10,
      );
      expect(
        routings.filter((r) =>
          (JSON.parse(r.triggers) as string[]).includes("audit"),
        ),
      ).toHaveLength(roundId === DEMO_ROUND_4_ID ? 3 : 4);
      expect(
        routings.filter((r) =>
          (JSON.parse(r.triggers) as string[]).includes("confidence"),
        ),
      ).toHaveLength(3);
      expect(
        routings.filter((r) =>
          (JSON.parse(r.triggers) as string[]).includes("slice"),
        ),
      ).toHaveLength(roundId === DEMO_ROUND_4_ID ? 2 : 3);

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
    }
  });
});
