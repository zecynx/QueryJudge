import { Hono } from "hono";
import { DEMO_RESET_CRON, isDemoMode } from "../demo/gate";
import { seedDemoData } from "../demo/seed";
import type { AppEnv } from "../middleware/auth";
import { dbFor, services } from "../runtime/context";

const demo = new Hono<AppEnv>();

// Public: lets the frontend show demo affordances (banner, landing copy).
// Registered outside requireAuth on purpose.
demo.get("/status", (c) => {
  if (!isDemoMode(services(c).config)) {
    return c.json({ demo: false });
  }
  return c.json({ demo: true, resetCron: DEMO_RESET_CRON });
});

// Manual reseed for the demo instance. Guarded by a bearer secret (not by
// session) so it can be triggered from ops tooling right after deploy.
demo.post("/reset", async (c) => {
  const config = services(c).config;
  if (!isDemoMode(config)) {
    return c.json({ error: "not_found" }, 404);
  }
  const token = config.demoResetToken;
  if (!token) {
    return c.json({ error: "demo_reset_not_configured" }, 503);
  }
  if (c.req.header("Authorization") !== `Bearer ${token}`) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await seedDemoData(dbFor(c), services(c).passwords);
  return c.json({ ok: true });
});

export default demo;
