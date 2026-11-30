import { Hono } from "hono";
import { DEMO_RESET_CRON, isDemoMode } from "../demo/gate";
import type { AppEnv } from "../middleware/auth";

const demo = new Hono<AppEnv>();

// Public: lets the frontend show demo affordances (banner, landing copy).
// Registered outside requireAuth on purpose.
demo.get("/status", (c) => {
  if (!isDemoMode(c.env)) {
    return c.json({ demo: false });
  }
  return c.json({ demo: true, resetCron: DEMO_RESET_CRON });
});

export default demo;
