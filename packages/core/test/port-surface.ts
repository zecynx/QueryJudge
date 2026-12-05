import { sql } from "drizzle-orm";
import type { Database } from "../src/db/database";

/** Compile-time guard: the port must not expose Drizzle's raw statement
 *  runners. `tsc --noEmit` fails if either line becomes valid again. */
export function rawRunnersAreNotOnThePort(db: Database): void {
  // @ts-expect-error raw run() is intentionally excluded from the port
  db.run(sql`select 1`);
  // @ts-expect-error raw all() is intentionally excluded from the port
  db.all(sql`select 1`);
}
