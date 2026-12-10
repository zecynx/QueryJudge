import { SELF, applyD1Migrations, env, testPasswordHasher, createDb } from "./helpers";
import type { Env } from "./helpers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import {
  evalRounds,
  fetchJobs,
  llmJobs,
  pairs,
  productSnapshots,
} from "../src/db/schema";
import {
  DEMO_ADMIN_USER_ID,
  DEMO_QUERY_SET_BENCHMARK_ID,
  DEMO_ROUND_5_ID,
  DEMO_ROUND_6_ID,
  DEMO_TENANT_ID,
} from "../src/demo/constants";
import { seedDemoData } from "../src/demo/seed";

const BASE = "http://example.com";

interface QueueItem {
  pair_id: string;
  product_id: string;
  prev_grade: number | null;
  changed_fields: string[];
  current_snapshot: { title: string; price: string | null };
}

let cookie = "";

async function resetDemo(): Promise<void> {
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);
  const token = await createSession(env.SESSIONS, {
    userId: DEMO_ADMIN_USER_ID,
    tenantId: DEMO_TENANT_ID,
  });
  cookie = `re_session=${token}`;
}

async function queuePairIds(): Promise<string[]> {
  const res = await SELF.fetch(`${BASE}/api/rounds/${DEMO_ROUND_6_ID}/invalidations`, {
    headers: { cookie },
  });
  const body = (await res.json()) as { items: QueueItem[] };
  return body.items.map((item) => item.pair_id);
}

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

describe("demo seed invalidations", () => {
  it("seeds the final draft with 95 reused and 5 invalidated pairs", async () => {
    const db = createDb(env as Env);
    const round = (
      await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_6_ID))
    )[0];
    expect(round.status).toBe("draft");
    expect(round.querySetId).toBe(DEMO_QUERY_SET_BENCHMARK_ID);
    expect(round.searchSourceId).toBe("demo-ss-es");

    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, DEMO_ROUND_6_ID));
    expect(roundPairs).toHaveLength(100);
    expect(roundPairs.filter((pair) => pair.reuseFlag === 1)).toHaveLength(95);
    expect(roundPairs.filter((pair) => pair.status === "invalidated")).toHaveLength(5);
    expect(roundPairs.filter((pair) => pair.status === "pending")).toHaveLength(0);

    const fetch = await db
      .select()
      .from(fetchJobs)
      .where(eq(fetchJobs.roundId, DEMO_ROUND_6_ID));
    expect(fetch.filter((job) => job.status === "success")).toHaveLength(10);

    const jobs = await db.select().from(llmJobs).where(eq(llmJobs.roundId, DEMO_ROUND_6_ID));
    expect(jobs).toHaveLength(0);
  });

  it("serves 5 invalidations with diffs against R5", async () => {
    const db = createDb(env as Env);
    const res = await SELF.fetch(`${BASE}/api/rounds/${DEMO_ROUND_6_ID}/invalidations`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: QueueItem[] };
    expect(body.items).toHaveLength(5);
    for (const item of body.items) {
      expect(item.prev_grade).not.toBeNull();
      expect(
        item.changed_fields.includes("title") || item.changed_fields.includes("price"),
      ).toBe(true);
      const pair = (
        await db.select().from(pairs).where(eq(pairs.id, item.pair_id))
      )[0];
      expect(pair.prevFingerprint).not.toBeNull();
      const previous = await db
        .select()
        .from(productSnapshots)
        .where(
          and(
            eq(productSnapshots.productId, item.product_id),
            eq(productSnapshots.fingerprint, pair.prevFingerprint!),
            eq(productSnapshots.roundId, DEMO_ROUND_5_ID),
          ),
        );
      expect(previous).toHaveLength(1);
    }

    const progress = await SELF.fetch(`${BASE}/api/rounds/${DEMO_ROUND_6_ID}/progress`, {
      headers: { cookie },
    });
    const progressBody = (await progress.json()) as {
      reuse: { reused: number; invalidated_pending: number };
    };
    expect(progressBody.reuse.reused).toBe(95);
    expect(progressBody.reuse.invalidated_pending).toBe(5);

    const first = body.items[0];
    const resolve = await SELF.fetch(
      `${BASE}/api/rounds/${DEMO_ROUND_6_ID}/invalidations/resolve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify({ pair_ids: [first.pair_id], action: "rejudge" }),
      },
    );
    expect(resolve.status).toBe(200);
    const pair = (await db.select().from(pairs).where(eq(pairs.id, first.pair_id)))[0];
    expect(pair.status).toBe("pending");
  });

  it("finishes R6 after reusing every invalidation and starting", async () => {
    await resetDemo();
    const db = createDb(env as Env);
    const pairIds = await queuePairIds();
    expect(pairIds).toHaveLength(5);

    const resolve = await SELF.fetch(
      `${BASE}/api/rounds/${DEMO_ROUND_6_ID}/invalidations/resolve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify({
          pair_ids: pairIds,
          action: "reuse",
          reason: "演示：确认沿用旧标签",
        }),
      },
    );
    expect(resolve.status).toBe(200);

    const start = await SELF.fetch(`${BASE}/api/rounds/${DEMO_ROUND_6_ID}/start`, {
      method: "POST",
      headers: { cookie },
    });
    expect(start.status).toBe(200);

    const round = (
      await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_6_ID))
    )[0];
    expect(round.status).toBe("done");
    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, DEMO_ROUND_6_ID));
    expect(roundPairs.filter((row) => row.status === "finalized")).toHaveLength(100);
  });

  it("enqueues LLM work for rejudged invalidations and starts into rating", async () => {
    await resetDemo();
    const db = createDb(env as Env);
    const pairIds = await queuePairIds();

    const resolve = await SELF.fetch(
      `${BASE}/api/rounds/${DEMO_ROUND_6_ID}/invalidations/resolve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify({ pair_ids: pairIds, action: "rejudge" }),
      },
    );
    expect(resolve.status).toBe(200);

    const jobs = await db.select().from(llmJobs).where(eq(llmJobs.roundId, DEMO_ROUND_6_ID));
    expect(jobs).toHaveLength(5);
    expect(jobs.every((job) => job.status === "pending")).toBe(true);

    const start = await SELF.fetch(`${BASE}/api/rounds/${DEMO_ROUND_6_ID}/start`, {
      method: "POST",
      headers: { cookie },
    });
    expect(start.status).toBe(200);

    const round = (
      await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_6_ID))
    )[0];
    expect(round.status).toBe("rating");
    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, DEMO_ROUND_6_ID));
    expect(roundPairs.filter((row) => row.status === "pending")).toHaveLength(5);
  });
});
