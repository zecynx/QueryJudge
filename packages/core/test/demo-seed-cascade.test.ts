import { SELF, applyD1Migrations, env, testPasswordHasher, createDb } from "./helpers";
import type { Env } from "./helpers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import {
  assignments,
  evalRounds,
  goldenResults,
  goldLabels,
  judgments,
  llmCascadeRoutings,
  pairs,
  productSnapshots,
  resampleRecords,
} from "../src/db/schema";
import {
  DEMO_PROJECT_ID,
  DEMO_QUERY_SET_BENCHMARK_ID,
  DEMO_RATER_USER_ID,
  DEMO_ROUND_4_ID,
  DEMO_ROUND_5_ID,
  DEMO_TENANT_ID,
} from "../src/demo/constants";
import { DEMO_SLICE_CATEGORY } from "../src/demo/fixtures";
import { seedDemoData } from "../src/demo/seed";

const BASE = "http://example.com";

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

      const sliceRows = await db
        .select({ routing: llmCascadeRoutings, pair: pairs })
        .from(llmCascadeRoutings)
        .innerJoin(pairs, eq(llmCascadeRoutings.pairId, pairs.id))
        .where(eq(llmCascadeRoutings.roundId, roundId));
      const sliced = sliceRows.filter((row) =>
        (JSON.parse(row.routing.triggers) as string[]).includes("slice"),
      );
      expect(sliced).toHaveLength(10);
      expect(sliced.every((row) => row.pair.queryId === "demo-q-9")).toBe(true);
      expect(sliced.every((row) => row.pair.reuseFlag === 0)).toBe(true);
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

  it("seeds audit resamples, one corrected overturn, and claimable R5 audits", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, testPasswordHasher);

    const r4Records = await db
      .select()
      .from(resampleRecords)
      .where(eq(resampleRecords.roundId, DEMO_ROUND_4_ID));
    expect(r4Records).toHaveLength(3);
    expect(r4Records.filter((record) => record.overturned === 1)).toHaveLength(1);
    const overturn = r4Records.find((record) => record.overturned === 1)!;
    const overturnPair = (
      await db.select().from(pairs).where(eq(pairs.id, overturn.pairId))
    )[0];
    expect(overturnPair.status).toBe("finalized");
    const active = await db
      .select()
      .from(goldLabels)
      .where(
        and(
          eq(goldLabels.queryId, overturnPair.queryId),
          eq(goldLabels.productId, overturnPair.productId),
          eq(goldLabels.active, 1),
        ),
      );
    expect(active).toHaveLength(1);
    expect(active[0].version).toBe(2);
    expect(active[0].source).toBe("arbitration");

    const r5Records = await db
      .select()
      .from(resampleRecords)
      .where(eq(resampleRecords.roundId, DEMO_ROUND_5_ID));
    expect(r5Records).toHaveLength(2);
    expect(r5Records.every((record) => record.overturned === 0)).toBe(true);

    const pendingAudits = await db
      .select()
      .from(assignments)
      .where(
        and(
          eq(assignments.userId, DEMO_RATER_USER_ID),
          eq(assignments.kind, "resample"),
          eq(assignments.status, "assigned"),
        ),
      );
    expect(pendingAudits).toHaveLength(4);
    for (const assignment of pendingAudits) {
      const records = await db
        .select()
        .from(resampleRecords)
        .where(eq(resampleRecords.pairId, assignment.pairId!));
      expect(records).toHaveLength(0);
    }

    const golden = await db.select().from(goldenResults);
    expect(golden.filter((result) => result.context === "in_task")).toHaveLength(30);
    expect(golden.filter((result) => result.context === "in_task" && result.correct === 1))
      .toHaveLength(29);

    const token = await createSession(env.SESSIONS, {
      userId: DEMO_RATER_USER_ID,
      tenantId: DEMO_TENANT_ID,
    });
    const res = await SELF.fetch(`${BASE}/api/projects/${DEMO_PROJECT_ID}/tasks/next`, {
      headers: { cookie: `re_session=${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task: { assignment_id: string } | null };
    expect(body.task).not.toBeNull();
  });
});
