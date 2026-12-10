import { applyD1Migrations, env, testPasswordHasher, createDb } from "./helpers";
import type { Env } from "./helpers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  arbitrations,
  assignments,
  evalRounds,
  goldenTasks,
  goldLabels,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  pairs,
} from "../src/db/schema";
import {
  DEMO_PROJECT_ID,
  DEMO_ROUND_1_ID,
} from "../src/demo/constants";
import { seedDemoData } from "../src/demo/seed";

describe("demo seed rounds", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("seeds the 100-pair human baseline with two blind votes and arbitration", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, testPasswordHasher);

    const round = (
      await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_1_ID))
    )[0];
    expect(round.status).toBe("done");
    expect(JSON.parse(round.config).judging.mode).toBe("human");

    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, DEMO_ROUND_1_ID));
    expect(roundPairs).toHaveLength(100);
    expect(roundPairs.every((pair) => pair.status === "finalized")).toBe(true);

    const initial = await db
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(pairs, eq(assignments.pairId, pairs.id))
      .where(and(eq(pairs.roundId, DEMO_ROUND_1_ID), eq(assignments.kind, "initial")));
    expect(initial).toHaveLength(200);

    const human = await db.select().from(judgments).where(eq(judgments.source, "human"));
    const pairIds = new Set(roundPairs.map((pair) => pair.id));
    expect(human.filter((judgment) => pairIds.has(judgment.pairId))).toHaveLength(200);

    const arbs = await db.select().from(arbitrations);
    expect(arbs.filter((arb) => pairIds.has(arb.pairId))).toHaveLength(20);

    const labels = await db
      .select()
      .from(goldLabels)
      .where(and(eq(goldLabels.projectId, DEMO_PROJECT_ID), eq(goldLabels.active, 1)));
    const r1Labels = labels.filter((label) =>
      roundPairs.some(
        (pair) => pair.queryId === label.queryId && pair.productId === label.productId,
      ),
    );
    expect(r1Labels).toHaveLength(100);
    expect(r1Labels.filter((label) => label.source === "human")).toHaveLength(80);
    expect(r1Labels.filter((label) => label.source === "arbitration")).toHaveLength(20);

    const golden = await db.select().from(goldenTasks);
    expect(golden).toHaveLength(20);

    const runs = await db.select().from(llmCalibrationRuns);
    expect(runs).toHaveLength(2);
    expect(runs.every((run) => run.status === "done" && run.confidenceGate === 1)).toBe(true);
    const items = await db.select().from(llmCalibrationItems);
    expect(items).toHaveLength(40);
  });
});
