/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "../src/db/client";
import {
  assignments,
  evalRounds,
  goldLabels,
  judgments,
  llmCascadeRoutings,
  llmConfigs,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
  users,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { resolvePairVotes } from "@queryjudge/core/judging/votes";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

let db: Database;
let tenantId = "";
let projectId = "";
let queryId = "";
let llmConfigId = "";
let secondaryLlmConfigId = "";

async function makePair(
  status: "pending" | "rating" = "pending",
  cascade = false,
) {
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId,
    projectId,
    name: `round-${roundId}`,
    status: "rating",
    ...(cascade
      ? {
          config: JSON.stringify({
            judging: {
              mode: "llm_cascade",
              llm_config_ids: [llmConfigId, secondaryLlmConfigId],
              routing: {
                confidence_threshold: 0.8,
                audit_ratio: 0,
                confidence_trigger: false,
                new_category_ratio: 0,
                slice_categories: [],
              },
            },
          }),
        }
      : {}),
  });
  const productId = `product-${crypto.randomUUID()}`;
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId,
    title: "Vote Product",
    fingerprint: `fp-${productId}`,
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId,
    snapshotId,
    rank: 1,
    status,
  });
  return { pairId, productId, roundId };
}

async function makeCascadePair(
  decision: "finalize_single" | "escalate" | null,
  status: "pending" | "rating" = "pending",
) {
  const pair = await makePair(status, true);
  if (decision !== null) {
    await db.insert(llmCascadeRoutings).values({
      id: crypto.randomUUID(),
      pairId: pair.pairId,
      roundId: pair.roundId,
      decision,
      triggers: JSON.stringify(decision === "escalate" ? ["audit"] : []),
      primaryConfidence: 0.9,
    });
  }
  return pair;
}

async function addVote(
  pairId: string,
  source: "human" | "llm",
  grade: number,
  createdAt?: Date,
) {
  let assignmentId: string | null = null;
  let judgeId: string | null = null;
  if (source === "human") {
    judgeId = crypto.randomUUID();
    await db.insert(users).values({
      id: judgeId,
      tenantId,
      email: `${judgeId}@example.com`,
      name: "Human Judge",
      passwordHash: "unused",
    });
    assignmentId = crypto.randomUUID();
    await db.insert(assignments).values({
      id: assignmentId,
      pairId,
      userId: judgeId,
      seq: 1,
    });
  }
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    assignmentId,
    source,
    grade,
    reason: `${source} vote`,
    judgeId,
    llmConfigId: source === "llm" ? llmConfigId : null,
    ...(createdAt ? { createdAt } : {}),
  });
}

async function pairStatus(pairId: string) {
  const rows = await db
    .select({ status: pairs.status })
    .from(pairs)
    .where(eq(pairs.id, pairId));
  return rows[0]?.status;
}

async function activeLabels(productId: string) {
  return db
    .select()
    .from(goldLabels)
    .where(
      and(
        eq(goldLabels.projectId, projectId),
        eq(goldLabels.queryId, queryId),
        eq(goldLabels.productId, productId),
        eq(goldLabels.active, 1),
      ),
    );
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Votes Tenant" });
  projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "Votes Project" });
  queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "vote query",
    hash: "vote-query-hash",
  });
  llmConfigId = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id: llmConfigId,
    projectId,
    name: "Vote LLM",
    provider: "workers_ai",
    model: "vote-model",
    promptTemplate: "vote",
  });
  secondaryLlmConfigId = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id: secondaryLlmConfigId,
    projectId,
    name: "Vote Secondary LLM",
    provider: "workers_ai",
    model: "vote-secondary-model",
    promptTemplate: "vote",
  });
});

describe("resolvePairVotes", () => {
  it("waits after one vote and moves a pending pair to rating", async () => {
    const { pairId, productId } = await makePair();
    await addVote(pairId, "human", 2);

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("waiting");
    expect(await pairStatus(pairId)).toBe("rating");
    expect(await activeLabels(productId)).toHaveLength(0);

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("waiting");
    expect(await pairStatus(pairId)).toBe("rating");
  });

  it("finalizes one llm vote in cascade when routing says finalize_single", async () => {
    const { pairId, productId } = await makeCascadePair("finalize_single");
    await addVote(pairId, "llm", 2);

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("agreed");
    expect(await pairStatus(pairId)).toBe("finalized");
    const labels = await activeLabels(productId);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 2, source: "llm" });
  });

  it.each(["escalate", null] as const)(
    "keeps one cascade vote waiting when routing is %s",
    async (decision) => {
      const { pairId, productId } = await makeCascadePair(decision);
      await addVote(pairId, "llm", 2);

      await expect(resolvePairVotes(db, pairId)).resolves.toBe("waiting");
      expect(await pairStatus(pairId)).toBe("rating");
      expect(await activeLabels(productId)).toHaveLength(0);
    },
  );

  it.each([
    { grades: [2, 2], result: "agreed", status: "finalized", labels: 1 },
    { grades: [1, 3], result: "to_arbitration", status: "arbitration", labels: 0 },
  ] as const)(
    "keeps existing two-vote cascade resolution for $grades",
    async ({ grades, result, status, labels: labelCount }) => {
      const { pairId, productId } = await makeCascadePair("escalate", "rating");
      await addVote(pairId, "llm", grades[0]);
      await addVote(pairId, "llm", grades[1]);

      await expect(resolvePairVotes(db, pairId)).resolves.toBe(result);
      expect(await pairStatus(pairId)).toBe(status);
      const labels = await activeLabels(productId);
      expect(labels).toHaveLength(labelCount);
      if (result === "agreed") {
        expect(labels[0]).toMatchObject({ grade: 2, source: "llm" });
      }
    },
  );

  it.each([
    { sources: ["human", "human"], goldSource: "human" },
    { sources: ["human", "llm"], goldSource: "human_llm" },
    { sources: ["llm", "llm"], goldSource: "llm" },
  ] as const)(
    "finalizes agreeing $sources votes with gold source $goldSource",
    async ({ sources, goldSource }) => {
      const { pairId, productId } = await makePair("rating");
      await addVote(pairId, sources[0], 3);
      await addVote(pairId, sources[1], 3);

      await expect(resolvePairVotes(db, pairId)).resolves.toBe("agreed");
      expect(await pairStatus(pairId)).toBe("finalized");
      const labels = await activeLabels(productId);
      expect(labels).toHaveLength(1);
      expect(labels[0]).toMatchObject({ grade: 3, source: goldSource });
    },
  );

  it("sends disagreeing human votes to arbitration without writing a gold label", async () => {
    const { pairId, productId } = await makePair("rating");
    await addVote(pairId, "human", 1);
    await addVote(pairId, "human", 3);

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("to_arbitration");
    expect(await pairStatus(pairId)).toBe("arbitration");
    expect(await activeLabels(productId)).toHaveLength(0);

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("to_arbitration");
    expect(await pairStatus(pairId)).toBe("arbitration");
    expect(await activeLabels(productId)).toHaveLength(0);
  });

  it("returns the finalized resolution without writing another gold label", async () => {
    const { pairId, productId } = await makePair("rating");
    await addVote(pairId, "human", 2);
    await addVote(pairId, "human", 2);
    await expect(resolvePairVotes(db, pairId)).resolves.toBe("agreed");

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("agreed");
    expect(await pairStatus(pairId)).toBe("finalized");
    expect(await activeLabels(productId)).toHaveLength(1);
  });

  it("repairs an orphaned finalized pair during vote resolution", async () => {
    const { pairId, productId } = await makePair("rating");
    await addVote(pairId, "human", 2);
    await addVote(pairId, "llm", 2);
    await db
      .update(pairs)
      .set({ status: "finalized" })
      .where(eq(pairs.id, pairId));
    expect(await activeLabels(productId)).toHaveLength(0);

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("agreed");

    expect(await pairStatus(pairId)).toBe("finalized");
    const labels = await activeLabels(productId);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({
      grade: 2,
      source: "human_llm",
      version: 1,
      active: 1,
    });

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("agreed");
    expect(await activeLabels(productId)).toHaveLength(1);
  });

  it("keeps invalidated pairs waiting without resolving their votes", async () => {
    const { pairId, productId } = await makePair("rating");
    await addVote(pairId, "human", 2);
    await addVote(pairId, "human", 2);
    await db.update(pairs).set({ status: "invalidated" }).where(eq(pairs.id, pairId));

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("waiting");
    expect(await pairStatus(pairId)).toBe("invalidated");
    expect(await activeLabels(productId)).toHaveLength(0);
  });

  it("uses only the first two votes if defensive history contains extra rows", async () => {
    const { pairId, productId } = await makePair("rating");
    await addVote(pairId, "human", 3, new Date("2026-01-01T00:00:00Z"));
    await addVote(pairId, "human", 3, new Date("2026-01-01T00:00:01Z"));
    await addVote(pairId, "llm", 1, new Date("2026-01-01T00:00:02Z"));

    await expect(resolvePairVotes(db, pairId)).resolves.toBe("agreed");
    expect(await pairStatus(pairId)).toBe("finalized");
    const labels = await activeLabels(productId);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ grade: 3, source: "human" });
  });
});
