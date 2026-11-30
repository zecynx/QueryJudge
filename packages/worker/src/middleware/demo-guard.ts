import { createMiddleware } from "hono/factory";
import { isDemoMode } from "../demo/gate";
import { DEMO_USER_ID } from "../demo/constants";
import type { AppEnv } from "./auth";

/**
 * Demo-instance vandalism guard. The demo account is fully interactive for
 * the evaluation workflow, but destructive configuration endpoints (project
 * delete/reconfigure, search-source/LLM-config delete) are denied so one
 * visitor cannot gut the instance for everyone before the daily reseed.
 * UX mirrors it by hiding the buttons; this middleware is the enforcement.
 * Inert unless DEMO_MODE=true. Must run after requireAuth.
 */
export const demoGuard = createMiddleware<AppEnv>(async (c, next) => {
  if (isDemoMode(c.env) && c.get("session")?.userId === DEMO_USER_ID) {
    return c.json({ error: "demo_guarded" }, 403);
  }
  await next();
});
