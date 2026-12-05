import { and, eq, lte } from "drizzle-orm";
import type {
  FetchMessageBody,
  JobQueue,
  LlmMessageBody,
  Services,
} from "@queryjudge/core";
import { fetchJobs, llmJobs } from "@queryjudge/core/db/schema";
import { STALE_PENDING_MINUTES } from "@queryjudge/core/judging/retry-policy";

// ---------------------------------------------------------------------------
// In-process queue
// ---------------------------------------------------------------------------

export interface QueueMessage<T> {
  readonly body: T;
  ack(): void;
  retry(): void;
}

export interface QueueBatch<T> {
  readonly messages: readonly QueueMessage<T>[];
}

export interface InProcessQueue<T> extends JobQueue<T> {
  /** Resolves once every accepted delivery has reached a final outcome,
   *  including deliveries currently sleeping between retries. */
  idle(): Promise<void>;
}

interface Delivery<T> {
  body: T;
  /** Deliveries already attempted; the first attempt is 0. */
  deliveries: number;
}

const DEFAULT_RETRY_DELAYS_MS = [0, 200, 1000];

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A shared permit pool. `acquire` resolves with a `release` callback; the
 * permit is transferred directly to the next waiter, so the total number of
 * outstanding permits never exceeds the configured `limit`.
 */
export interface Limiter {
  acquire(): Promise<() => void>;
}

export function createLimiter(limit: number): Limiter {
  const max = Math.max(1, Math.floor(limit));
  let available = max;
  const waiters: Array<() => void> = [];

  return {
    async acquire(): Promise<() => void> {
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        const next = waiters.shift();
        if (next) {
          // Hand the permit straight to the next waiter instead of bumping
          // `available`, so a concurrent acquire cannot steal it in between.
          next();
        } else {
          available += 1;
        }
      };

      if (available > 0) {
        available -= 1;
        return release;
      }
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
      return release;
    },
  };
}

/**
 * A queue backend that runs the consumer in this process.
 *
 * The queue keeps its own FIFO and at most `concurrency` deliveries in
 * flight. Retry/ack semantics mirror the Workers queue binding: a consumer
 * that returns without retry() has acked the message, and a consumer that
 * throws is treated as a retry. A delivery is attempted at most
 * `retryDelaysMs.length` times; the delay before attempt N+1 is
 * `retryDelaysMs[N - 1]`.
 */
export function createInProcessQueue<T>(opts: {
  consumer: (services: Services, batch: QueueBatch<T>) => Promise<void>;
  getServices: () => Services;
  concurrency: number;
  /** Shared cross-queue permit pool. A permit is held only while the
   *  consumer runs, never during the retry sleep. */
  limiter?: Limiter;
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  onError?: (err: unknown) => void;
}): InProcessQueue<T> {
  const concurrency = Math.max(1, Math.floor(opts.concurrency));
  const retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const queued: Delivery<T>[] = [];
  let active = 0;
  // Counts accepted-but-not-final deliveries, including retries sleeping
  // outside the runnable queue. idle() must not return while one is pending.
  let pending = 0;

  function schedule(): void {
    while (active < concurrency && queued.length > 0) {
      const delivery = queued.shift();
      if (!delivery) return;
      active += 1;
      void run(delivery);
    }
  }

  async function run(delivery: Delivery<T>): Promise<void> {
    let retried = false;
    const message: QueueMessage<T> = {
      body: delivery.body,
      ack() {
        retried = false;
      },
      retry() {
        retried = true;
      },
    };

    let release: (() => void) | undefined;
    try {
      release = await opts.limiter?.acquire();
      try {
        await opts.consumer(opts.getServices(), { messages: [message] });
      } catch {
        // A thrown consumer behaves exactly like retry(), matching how the
        // Workers handler treats an uncaught batch failure.
        retried = true;
      }
    } finally {
      release?.();
    }

    if (retried) {
      const attempted = delivery.deliveries + 1;
      if (attempted < retryDelaysMs.length) {
        await sleep(retryDelaysMs[attempted - 1]);
        queued.push({ body: delivery.body, deliveries: attempted });
      } else {
        try {
          opts.onError?.(new Error("queue retry exhausted"));
        } catch {
          // An observer must never wedge the queue's accounting.
        }
        pending -= 1;
      }
    } else {
      pending -= 1;
    }

    active -= 1;
    schedule();
  }

  return {
    async send(body: T): Promise<void> {
      pending += 1;
      queued.push({ body, deliveries: 0 });
      schedule();
    },

    async sendBatch(messages: { body: T }[]): Promise<void> {
      // The cloud queue consumes a batch as one unit, but our consumers
      // process messages independently. Enqueuing each body separately keeps
      // the same per-message ack/retry semantics.
      for (const message of messages) {
        pending += 1;
        queued.push({ body: message.body, deliveries: 0 });
      }
      schedule();
    },

    async idle(): Promise<void> {
      while (pending > 0 || active > 0 || queued.length > 0) {
        await defaultSleep(0);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Startup recovery
// ---------------------------------------------------------------------------

export interface RecoveryQueues {
  searchFetch?: JobQueue<FetchMessageBody>;
  llmAnnotate?: JobQueue<LlmMessageBody>;
}

/**
 * Re-enqueues pending job rows whose queue message may have been lost.
 *
 * A row is considered stale once its `updated_at` is at or older than
 * `staleMinutes` (defaults to the shared 10-minute boundary). Fresh rows are
 * left alone: their in-flight consumer may still finish them. Missing queues
 * degrade to zero, which is the normal case for a deployment that does not
 * use a queue.
 */
export async function recoverPendingJobs(
  services: Services,
  queues: RecoveryQueues,
  opts: { staleMinutes?: number; now?: () => number } = {},
): Promise<{ searchFetch: number; llmAnnotate: number }> {
  const staleMinutes = opts.staleMinutes ?? STALE_PENDING_MINUTES;
  const nowMs = opts.now ? opts.now() : Date.now();
  const staleBefore = new Date(nowMs - staleMinutes * 60_000);

  let searchFetch = 0;
  if (queues.searchFetch) {
    const rows = await services.db
      .select({ roundId: fetchJobs.roundId, queryId: fetchJobs.queryId })
      .from(fetchJobs)
      .where(and(eq(fetchJobs.status, "pending"), lte(fetchJobs.updatedAt, staleBefore)));
    if (rows.length > 0) {
      await queues.searchFetch.sendBatch(
        rows.map((row) => ({
          body: { round_id: row.roundId, query_id: row.queryId } satisfies FetchMessageBody,
        })),
      );
      searchFetch = rows.length;
    }
  }

  let llmAnnotate = 0;
  if (queues.llmAnnotate) {
    const rows = await services.db
      .select({
        id: llmJobs.id,
        roundId: llmJobs.roundId,
        pairId: llmJobs.pairId,
        llmConfigId: llmJobs.llmConfigId,
      })
      .from(llmJobs)
      .where(and(eq(llmJobs.status, "pending"), lte(llmJobs.updatedAt, staleBefore)));
    if (rows.length > 0) {
      await queues.llmAnnotate.sendBatch(
        rows.map((row) => ({
          body: {
            kind: "pair",
            round_id: row.roundId,
            pair_id: row.pairId,
            llm_config_id: row.llmConfigId,
            job_id: row.id,
          } satisfies LlmMessageBody,
        })),
      );
      llmAnnotate = rows.length;
    }
  }

  return { searchFetch, llmAnnotate };
}
