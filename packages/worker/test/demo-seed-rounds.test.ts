/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { and, asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  evalRounds,
  goldLabels,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  pairs,
  productSnapshots,
} from "../src/db/schema";
import { seedDemoData } from "../src/demo/seed";
import type { Env } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

describe("demo seed rounds", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("seeds three rounds with consistent metrics semantics", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db);

    // Round statuses: done / done / rating.
    const rounds = await db.select().from(evalRounds).orderBy(asc(evalRounds.id));
    expect(rounds.map((r) => r.id)).toEqual(["demo-round-1", "demo-round-2", "demo-round-3"]);
    expect(rounds.map((r) => r.status)).toEqual(["done", "done", "rating"]);

    // At most one active gold label per (query, product).
    const labels = await db.select().from(goldLabels).where(eq(goldLabels.active, 1));
    expect(labels.length).toBeGreaterThan(0);
    const keys = labels.map((l) => `${l.queryId}:${l.productId}`);
    expect(new Set(keys).size).toBe(keys.length);

    // Round 2 has fingerprint-consistent reused pairs carrying reused votes.
    const r2Reused = await db
      .select()
      .from(pairs)
      .where(and(eq(pairs.roundId, "demo-round-2"), eq(pairs.reuseFlag, 1)));
    expect(r2Reused.length).toBeGreaterThan(0);
    for (const p of r2Reused) {
      const snap = await db
        .select()
        .from(productSnapshots)
        .where(eq(productSnapshots.id, p.snapshotId));
      const label = labels.find((l) => l.queryId === p.queryId && l.productId === p.productId);
      expect(label?.fingerprint).toBe(snap[0].fingerprint);
      const reusedVotes = await db
        .select()
        .from(judgments)
        .where(and(eq(judgments.pairId, p.id), eq(judgments.source, "reused")));
      expect(reusedVotes).toHaveLength(1);
    }

    // Round 2 also produced human_llm-sourced labels (fresh pairs agreed).
    const humanLlmLabels = labels.filter((l) => l.source === "human_llm");
    expect(humanLlmLabels.length).toBeGreaterThan(0);

    // Calibration run is done with per-task items.
    const runs = await db.select().from(llmCalibrationRuns);
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("done");
    const items = await db.select().from(llmCalibrationItems);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.status === "done")).toBe(true);
  });

  it("round 3 has claimable pending pairs for the demo account", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db);
    const pending = await db
      .select()
      .from(pairs)
      .where(and(eq(pairs.roundId, "demo-round-3"), eq(pairs.status, "pending")));
    expect(pending.length).toBeGreaterThanOrEqual(20);
  });
});
