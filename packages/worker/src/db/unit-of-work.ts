import type { BatchItem } from "drizzle-orm/batch";
import type { DrizzleDb } from "./client";

export interface UnitOfWorkResult {
  changes: number;
}

/**
 * Runs write statements as one atomic D1 batch and reports the affected-row
 * count of each statement, in order.
 *
 * `build` receives the handle every statement must be built with (`tx`);
 * callers must never capture an outer `db` inside the callback. D1 has no
 * interactive transactions, so `tx` is the batch handle itself: the whole
 * callback is one all-or-nothing commit. An empty build is a no-op and never
 * reaches D1.
 */
export async function unitOfWork(
  db: DrizzleDb,
  build: (tx: DrizzleDb) => readonly BatchItem<"sqlite">[],
): Promise<UnitOfWorkResult[]> {
  const statements = build(db);
  if (statements.length === 0) return [];
  const results = await db.batch(
    statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
  );
  return results.map((result) => ({ changes: result.meta.changes }));
}
