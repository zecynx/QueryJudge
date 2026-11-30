import type { Env } from "../env";

/** Daily demo reseed schedule (UTC), declared in wrangler.toml [triggers]. */
export const DEMO_RESET_CRON = "17 3 * * *";

/** Demo features exist only when the deployment opts in via [env.demo]. */
export function isDemoMode(env: Env): boolean {
  return env.DEMO_MODE === "true";
}
