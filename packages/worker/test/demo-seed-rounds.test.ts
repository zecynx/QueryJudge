/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { and, asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { argon2PasswordHasher } from "../src/adapters/cloudflare/passwords";
import { createDb } from "../src/db/client";
import {
  assignments,
  evalRounds,
  goldLabels,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  pairs,
  productSnapshots,
} from "@queryjudge/core/db/schema";
import { DEMO_ADMIN_USER_ID, DEMO_RATER_IDS, DEMO_RATER_USER_ID } from "@queryjudge/core/demo/constants";
import { seedDemoData } from "@queryjudge/core/demo/seed";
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

  it("seeds five rounds with consistent metrics semantics", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, argon2PasswordHasher);

    // Round statuses: done / done / rating / done / arbitrating.
    const rounds = await db.select().from(evalRounds).orderBy(asc(evalRounds.id));
    expect(rounds.map((r) => r.id)).toEqual([
      "demo-round-1",
      "demo-round-2",
      "demo-round-3",
      "demo-round-4",
      "demo-round-5",
    ]);
    expect(rounds.map((r) => r.status)).toEqual([
      "done",
      "done",
      "rating",
      "done",
      "arbitrating",
    ]);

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

    // Both calibration runs are done with per-task items.
    const runs = await db.select().from(llmCalibrationRuns);
    expect(runs).toHaveLength(2);
    expect(runs.every((run) => run.status === "done")).toBe(true);
    const items = await db.select().from(llmCalibrationItems);
    expect(items).toHaveLength(40);
    expect(items.every((i) => i.status === "done")).toBe(true);
  });

  it("seeds two calibrated AI judges with kappa, ECE and a passing gate", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, argon2PasswordHasher);

    const configs = await db.select().from(llmConfigs);
    expect(configs).toHaveLength(2);
    expect(configs.every((c) => c.enabled === 1)).toBe(true);
    expect(new Set(configs.map((c) => c.model)).size).toBe(2);

    const runs = await db.select().from(llmCalibrationRuns);
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(run.status).toBe("done");
      expect(run.kappa).not.toBeNull();
      expect(run.ece).not.toBeNull();
      expect(run.ece!).toBeLessThanOrEqual(0.15);
      expect(run.confidenceGate).toBe(1);

      const items = await db
        .select()
        .from(llmCalibrationItems)
        .where(eq(llmCalibrationItems.runId, run.id));
      expect(items).toHaveLength(20);
      expect(items.every((i) => i.status === "done" && i.confidence !== null)).toBe(true);
    }

    // mini 16/20 correct, pro 19/20 correct.
    const correctByRun = new Map<string, number>();
    for (const run of runs) {
      const items = await db
        .select()
        .from(llmCalibrationItems)
        .where(eq(llmCalibrationItems.runId, run.id));
      correctByRun.set(run.id, items.filter((i) => i.correct === 1).length);
    }
    expect([...correctByRun.values()].sort()).toEqual([16, 19]);
  });

  it("round 3 has claimable pending pairs for the demo account", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, argon2PasswordHasher);
    const pending = await db
      .select()
      .from(pairs)
      .where(and(eq(pairs.roundId, "demo-round-3"), eq(pairs.status, "pending")));
    expect(pending.length).toBeGreaterThanOrEqual(20);
  });

  it("attributes a deterministic subset of round-1 first votes to the demo rater", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, argon2PasswordHasher);

    const demoAssignments = await db
      .select()
      .from(assignments)
      .where(and(eq(assignments.userId, DEMO_RATER_USER_ID), eq(assignments.kind, "initial")));
    expect(demoAssignments.length).toBeGreaterThan(0);

    // Every re-attributed assignment is submitted and carries exactly one
    // judgment by the demo rater; low grades keep their reasons.
    for (const a of demoAssignments) {
      expect(a.status).toBe("submitted");
      const js = await db.select().from(judgments).where(eq(judgments.assignmentId, a.id));
      expect(js).toHaveLength(1);
      expect(js[0].judgeId).toBe(DEMO_RATER_USER_ID);
      if (js[0].grade < 2) {
        expect(js[0].reason?.trim()).not.toBe("");
      }
    }

    // All of them sit on round-1 pairs.
    const round1Pairs = await db
      .select()
      .from(pairs)
      .where(eq(pairs.roundId, "demo-round-1"));
    const round1PairIds = new Set(round1Pairs.map((p) => p.id));
    for (const a of demoAssignments) {
      expect(round1PairIds.has(a.pairId)).toBe(true);
    }

    // Human vote composition per pair is unchanged (exactly two; disagreeing
    // pairs additionally carry one arbitration judgment), and the fake
    // raters' votes plus the demo rater's account for every human judgment.
    // (Join instead of inArray: round-1 pair count exceeds D1's variable cap.)
    const round1Judgments = (
      await db
        .select({ judgment: judgments })
        .from(judgments)
        .innerJoin(pairs, eq(judgments.pairId, pairs.id))
        .where(and(eq(pairs.roundId, "demo-round-1"), eq(judgments.source, "human")))
    ).map((r) => r.judgment);
    const votesPerPair = new Map<string, number>();
    for (const j of round1Judgments) {
      votesPerPair.set(j.pairId, (votesPerPair.get(j.pairId) ?? 0) + 1);
    }
    for (const n of votesPerPair.values()) {
      expect(n).toBe(2);
    }
    const fakeVotes = round1Judgments.filter((j) =>
      (DEMO_RATER_IDS as readonly string[]).includes(j.judgeId ?? ""),
    );
    expect(fakeVotes.length + demoAssignments.length).toBe(round1Judgments.length);
  });
});

describe("demo seed round-3 work queues", () => {
  it("seeds arbitration-pending cases with two disagreeing votes and no admin vote", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, argon2PasswordHasher);

    const pending = await db
      .select()
      .from(pairs)
      .where(and(eq(pairs.roundId, "demo-round-3"), eq(pairs.status, "arbitration")));
    expect(pending.length).toBeGreaterThanOrEqual(5);

    for (const pair of pending) {
      const votes = await db
        .select()
        .from(judgments)
        .where(and(eq(judgments.pairId, pair.id), eq(judgments.source, "human")));
      expect(votes).toHaveLength(2);
      expect(votes[0].grade).not.toBe(votes[1].grade);
      expect(votes.some((v) => v.judgeId === DEMO_ADMIN_USER_ID)).toBe(false);
    }
  });

  it("seeds invalidated pairs with staged previous data and a diffable previous snapshot", async () => {
    const db = createDb(env as Env);
    await seedDemoData(db, argon2PasswordHasher);

    const invalidated = await db
      .select()
      .from(pairs)
      .where(and(eq(pairs.roundId, "demo-round-3"), eq(pairs.status, "invalidated")));
    expect(invalidated.length).toBeGreaterThanOrEqual(2);

    for (const pair of invalidated) {
      expect(pair.prevGrade).not.toBeNull();
      expect(pair.prevFingerprint).not.toBeNull();

      // The previous snapshot exists in another round, so the queue can
      // render a per-field diff instead of "无历史快照".
      const prevSnaps = await db
        .select()
        .from(productSnapshots)
        .where(
          and(
            eq(productSnapshots.productId, pair.productId),
            eq(productSnapshots.fingerprint, pair.prevFingerprint!),
          ),
        );
      expect(prevSnaps.some((s) => s.roundId !== "demo-round-3")).toBe(true);

      // The current snapshot's fingerprint differs — that is why the pair
      // was invalidated.
      const current = await db
        .select()
        .from(productSnapshots)
        .where(eq(productSnapshots.id, pair.snapshotId));
      expect(current[0].fingerprint).not.toBe(pair.prevFingerprint);
    }
  });
});
