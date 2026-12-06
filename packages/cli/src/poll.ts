import { RuntimeError } from "./errors.js";

/** Reads and waits on a value until it reaches a terminal state or the deadline passes. */
export interface PollOptions<T> {
  read: () => Promise<T>;
  isDone: (value: T) => boolean;
  describe: (value: T) => string;
  timeoutMs: number;
  intervalMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Polls `read` at a fixed interval until `isDone` accepts a value.
 *
 * The deadline is computed once from `now() + timeoutMs`; there is no backoff.
 * A timeout throws a {@link RuntimeError} that includes the last observed value.
 */
export async function pollUntil<T>(opts: PollOptions<T>): Promise<T> {
  const deadline = opts.now() + opts.timeoutMs;
  for (;;) {
    const value = await opts.read();
    if (opts.isDone(value)) {
      return value;
    }
    if (opts.now() >= deadline) {
      throw new RuntimeError(
        `轮询超时（最后观测：${opts.describe(value)}）`,
      );
    }
    const remaining = Math.max(0, deadline - opts.now());
    await opts.sleep(Math.min(opts.intervalMs, remaining));
  }
}
