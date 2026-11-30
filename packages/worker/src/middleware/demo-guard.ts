import { createMiddleware } from "hono/factory";
import { isDemoMode } from "../demo/gate";
import { DEMO_ADMIN_USER_ID, DEMO_RATER_USER_ID } from "../demo/constants";
import type { AppEnv } from "./auth";

/** Both loginable demo accounts (rater / admin) are guarded alike. */
const DEMO_ACCOUNT_IDS: ReadonlySet<string> = new Set([
  DEMO_RATER_USER_ID,
  DEMO_ADMIN_USER_ID,
]);

/**
 * Demo-instance vandalism guard. The demo accounts are fully interactive for
 * the evaluation workflow, but destructive configuration endpoints (project
 * delete/reconfigure, search-source/LLM-config delete) are denied so one
 * visitor cannot gut the instance for everyone before the daily reseed.
 * UX mirrors it by hiding the buttons; this middleware is the enforcement.
 * Inert unless DEMO_MODE=true. Must run after requireAuth.
 */
export const demoGuard = createMiddleware<AppEnv>(async (c, next) => {
  const userId = c.get("session")?.userId;
  if (isDemoMode(c.env) && userId !== undefined && DEMO_ACCOUNT_IDS.has(userId)) {
    return c.json({ error: "demo_guarded" }, 403);
  }
  await next();
});
