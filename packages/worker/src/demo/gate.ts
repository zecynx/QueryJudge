import type { CoreConfig } from "../runtime/services";

/** Daily demo reseed schedule (UTC), declared in wrangler.toml [triggers]. */
export const DEMO_RESET_CRON = "17 3 * * *";

/** Demo features exist only when the deployment opts in via [env.demo]. */
export function isDemoMode(config: CoreConfig): boolean {
  return config.demoMode;
}

/** Demo-mode hard cap on how many queries one round may draw from a query
 *  set (round creation answers 409 demo_round_too_large above it). A demo
 *  instance only hosts the evaluation-flow walkthrough, so an oversized
 *  round must not drown it; normal deployments only soft-warn in the UI. */
export const DEMO_ROUND_QUERY_CAP = 2000;
