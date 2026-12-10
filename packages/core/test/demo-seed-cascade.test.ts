import { applyD1Migrations, env, testPasswordHasher, createDb } from "./helpers";
import type { Env } from "./helpers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  evalRounds,
  judgments,
  llmCascadeRoutings,
  pairs,
  productSnapshots,
} from "../src/db/schema";
import {
  DEMO_QUERY_SET_BENCHMARK_ID,
  DEMO_ROUND_4_ID,
  DEMO_ROUND_5_ID,
} from "../src/demo/constants";
import { DEMO_SLICE_CATEGORY } from "../src/demo/fixtures";
import { seedDemoData } from "../src/demo/seed";

describe("demo seed cascade rounds", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("seeds R4/R5 cascade routing with truthful triggers", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, testPasswordHasher);

    for (const [roundId, status, reused, single, escalated, triggers] of [
      [DEMO_ROUND_4_ID, "done", 30, 49, 21, { slice: 10, confidence: 4, audit: 7 }],
      [DEMO_ROUND_5_ID, "arbitrating", 40, 42, 18, { slice: 10, confidence: 2, audit: 6 }],
    ] as const) {
      const round = (
        await db.select().from(evalRounds).where(eq(evalRounds.id, roundId))
      )[0];
      expect(round.status).toBe(status);
      const config = JSON.parse(round.config);
      expect(config.judging.mode).toBe("llm_cascade");
      expect(config.judging.routing.slice_categories).toEqual([DEMO_SLICE_CATEGORY]);
      expect(config.judging.routing.new_category_ratio).toBe(0);
      expect(round.querySetId).toBe(DEMO_QUERY_SET_BENCHMARK_ID);
      const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
      expect(roundPairs).toHaveLength(100);
      expect(roundPairs.filter((pair) => pair.reuseFlag === 1)).toHaveLength(reused);
      const routings = await db
        .select()
        .from(llmCascadeRoutings)
        .where(eq(llmCascadeRoutings.roundId, roundId));
      expect(routings).toHaveLength(single + escalated);
      expect(routings.filter((row) => row.decision === "finalize_single")).toHaveLength(single);
      expect(routings.filter((row) => row.decision === "escalate")).toHaveLength(escalated);
      const triggerCounts = { slice: 0, confidence: 0, audit: 0 };
      for (const routing of routings) {
        for (const trigger of JSON.parse(routing.triggers) as string[]) {
          triggerCounts[trigger as keyof typeof triggerCounts] += 1;
        }
      }
      expect(triggerCounts).toEqual(triggers);
    }

    const pending = await db
      .select()
      .from(pairs)
      .where(and(eq(pairs.roundId, DEMO_ROUND_5_ID), eq(pairs.status, "arbitration")));
    expect(pending).toHaveLength(1);
    const pendingVotes = await db
      .select()
      .from(judgments)
      .where(and(eq(judgments.pairId, pending[0].id), eq(judgments.source, "llm")));
    expect(pendingVotes).toHaveLength(2);
    expect(pendingVotes[0].grade).not.toBe(pendingVotes[1].grade);

    const slicePairs = await db
      .select({ pair: pairs, snapshot: productSnapshots })
      .from(pairs)
      .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
      .where(
        and(
          eq(pairs.roundId, DEMO_ROUND_4_ID),
          eq(productSnapshots.category, DEMO_SLICE_CATEGORY),
        ),
      );
    expect(slicePairs).toHaveLength(10);
  });
});
