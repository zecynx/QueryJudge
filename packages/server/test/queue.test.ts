import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  FetchMessageBody,
  JobQueue,
  LlmMessageBody,
  Services,
} from "@queryjudge/core";
import {
  createInProcessQueue,
  createLimiter,
  recoverPendingJobs,
  type QueueBatch,
} from "../src/adapters/queue";
import { migrateDatabase, openDatabase } from "../src/db/sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../core/drizzle");

function fakeServices(): Services {
  return { config: { masterKey: "", demoMode: false } } as Services;
}

function recordingQueue<T>() {
  const bodies: T[] = [];
  const queue: JobQueue<T> = {
    async send(body) {
      bodies.push(body);
    },
    async sendBatch(messages) {
      for (const message of messages) bodies.push(message.body);
    },
  };
  return { queue, bodies };
}

describe("in-process queue", () => {
  it("delivers acked messages and stops", async () => {
    const seen: string[] = [];
    const queue = createInProcessQueue<string>({
      consumer: async (_s, batch) => {
        for (const m of batch.messages) {
          seen.push(m.body);
          m.ack();
        }
      },
      getServices: fakeServices,
      concurrency: 2,
    });
    await queue.send("a");
    await queue.sendBatch([{ body: "b" }, { body: "c" }]);
    await queue.idle();
    expect(seen.sort()).toEqual(["a", "b", "c"]);
  });

  it("redelivers retried messages a bounded number of times", async () => {
    let calls = 0;
    const queue = createInProcessQueue<string>({
      consumer: async (_s, batch) => {
        calls += 1;
        batch.messages[0].retry();
      },
      getServices: fakeServices,
      concurrency: 1,
      retryDelaysMs: [0, 0, 0],
      sleep: async () => {},
    });
    await queue.send("x");
    await queue.idle();
    expect(calls).toBe(3);
  });

  it("treats a thrown consumer as a retry", async () => {
    let calls = 0;
    const queue = createInProcessQueue<string>({
      consumer: async () => {
        calls += 1;
        throw new Error("boom");
      },
      getServices: fakeServices,
      concurrency: 1,
      retryDelaysMs: [0, 0],
      sleep: async () => {},
      onError: () => {},
    });
    await queue.send("x");
    await queue.idle();
    expect(calls).toBe(2);
  });

  it("never exceeds the concurrency limit", async () => {
    let active = 0;
    let maxActive = 0;
    const queue = createInProcessQueue<number>({
      consumer: async (_s, batch) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        batch.messages[0].ack();
      },
      getServices: fakeServices,
      concurrency: 2,
    });
    await queue.sendBatch(Array.from({ length: 8 }, (_, i) => ({ body: i })));
    await queue.idle();
    expect(maxActive).toBe(2);
  });

  it("reports an error when retries are exhausted", async () => {
    const errors: unknown[] = [];
    const queue = createInProcessQueue<string>({
      consumer: async (_s, batch) => {
        batch.messages[0].retry();
      },
      getServices: fakeServices,
      concurrency: 1,
      retryDelaysMs: [0, 0],
      sleep: async () => {},
      onError: (err) => errors.push(err),
    });
    await queue.send("x");
    await queue.idle();
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe("queue retry exhausted");
  });

  it("bounds combined in-flight work across queues sharing one limiter", async () => {
    const limiter = createLimiter(2);
    let active = 0;
    let maxActive = 0;
    const consumer = async (
      _s: Services,
      batch: QueueBatch<string>,
    ): Promise<void> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      batch.messages[0].ack();
    };
    const first = createInProcessQueue<string>({
      consumer,
      getServices: fakeServices,
      concurrency: 4,
      limiter,
    });
    const second = createInProcessQueue<string>({
      consumer,
      getServices: fakeServices,
      concurrency: 4,
      limiter,
    });

    await first.sendBatch(Array.from({ length: 6 }, (_, i) => ({ body: `a${i}` })));
    await second.sendBatch(Array.from({ length: 6 }, (_, i) => ({ body: `b${i}` })));
    await Promise.all([first.idle(), second.idle()]);

    expect(maxActive).toBe(2);
  });
});

describe("recoverPendingJobs", () => {
  const NOW = new Date("2026-12-05T12:00:00Z").getTime();
  const STALE = new Date(NOW - 60 * 60 * 1000);
  const FRESH = new Date(NOW - 60 * 1000);
  let handle: ReturnType<typeof openDatabase> | undefined;

  afterEach(() => {
    handle?.raw.close();
    handle = undefined;
  });

  function fixture() {
    handle = openDatabase(":memory:");
    migrateDatabase(handle.db, MIGRATIONS);
    // fetch_jobs/llm_jobs carry FK chains that are irrelevant to recovery;
    // disabling enforcement here keeps the fixture to the two job tables.
    handle.raw.pragma("foreign_keys = OFF");

    const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
    const insertFetch = handle.raw.prepare(
      `insert into "fetch_jobs" ("id", "round_id", "query_id", "status", "attempts", "created_at", "updated_at")
       values (?, ?, ?, ?, ?, ?, ?)`,
    );
    insertFetch.run("fetch-stale", "round-1", "query-1", "pending", 0, seconds(STALE), seconds(STALE));
    insertFetch.run("fetch-fresh", "round-1", "query-2", "pending", 0, seconds(FRESH), seconds(FRESH));

    const insertLlm = handle.raw.prepare(
      `insert into "llm_jobs" ("id", "round_id", "pair_id", "llm_config_id", "status", "attempts", "prompt_version", "created_at", "updated_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertLlm.run(
      "llm-stale",
      "round-1",
      "pair-1",
      "cfg-1",
      "pending",
      0,
      1,
      seconds(STALE),
      seconds(STALE),
    );
    insertLlm.run(
      "llm-fresh",
      "round-1",
      "pair-2",
      "cfg-1",
      "pending",
      0,
      1,
      seconds(FRESH),
      seconds(FRESH),
    );

    return handle.db;
  }

  it("redelivers only stale pending jobs with the right message bodies", async () => {
    const db = fixture();
    const fetch = recordingQueue<FetchMessageBody>();
    const llm = recordingQueue<LlmMessageBody>();

    const result = await recoverPendingJobs(
      { db } as Services,
      { searchFetch: fetch.queue, llmAnnotate: llm.queue },
      { now: () => NOW },
    );

    expect(result).toEqual({ searchFetch: 1, llmAnnotate: 1 });
    expect(fetch.bodies).toEqual([{ round_id: "round-1", query_id: "query-1" }]);
    expect(llm.bodies).toEqual([
      {
        kind: "pair",
        round_id: "round-1",
        pair_id: "pair-1",
        llm_config_id: "cfg-1",
        job_id: "llm-stale",
      },
    ]);
  });

  it("returns zero when the queues are not configured", async () => {
    const db = fixture();
    const result = await recoverPendingJobs({ db } as Services, {}, { now: () => NOW });
    expect(result).toEqual({ searchFetch: 0, llmAnnotate: 0 });
  });

  it("recovers a pending row written in the current second with staleMinutes 0", async () => {
    handle = openDatabase(":memory:");
    migrateDatabase(handle.db, MIGRATIONS);
    handle.raw.pragma("foreign_keys = OFF");

    // NOW is second-aligned; the row's updated_at lands exactly on the
    // boundary, which `lt` would skip but `lte` must deliver.
    const seconds = Math.floor(NOW / 1000);
    handle.raw
      .prepare(
        `insert into "fetch_jobs" ("id", "round_id", "query_id", "status", "attempts", "created_at", "updated_at")
         values (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("fetch-now", "round-1", "query-now", "pending", 0, seconds, seconds);

    const fetch = recordingQueue<FetchMessageBody>();
    const result = await recoverPendingJobs(
      { db: handle.db } as Services,
      { searchFetch: fetch.queue },
      { staleMinutes: 0, now: () => NOW },
    );

    expect(result).toEqual({ searchFetch: 1, llmAnnotate: 0 });
    expect(fetch.bodies).toEqual([{ round_id: "round-1", query_id: "query-now" }]);
  });
});
