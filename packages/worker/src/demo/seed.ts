import type { DrizzleDb } from "../db/client";
import { seedDemoBase } from "./seed-base";
import { seedDemoRounds } from "./seed-rounds";

/**
 * Full demo reseed: wipes the demo tenant (including anything visitors
 * created) and rebuilds base data + the three demo rounds. Idempotent by
 * construction — safe to run from the reset endpoint and the daily cron.
 */
export async function seedDemoData(db: DrizzleDb): Promise<void> {
  await seedDemoBase(db);
  await seedDemoRounds(db);
}
