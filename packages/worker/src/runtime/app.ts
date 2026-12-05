import { DrizzleQueryError } from "drizzle-orm";
import { Hono } from "hono";
import { setupState } from "@queryjudge/core/db/schema";
import arbitrationRoutes from "../routes/arbitration";
import auditRoutes from "../routes/audit";
import authRoutes from "../routes/auth";
import demoRoutes from "../routes/demo";
import examRoutes from "../routes/exam";
import exportRoutes from "../routes/export";
import goldenRoutes from "../routes/golden";
import invalidationsRoutes from "../routes/invalidations";
import judgmentsRoutes from "../routes/judgments";
import llmConfigsRoutes from "../routes/llm-configs";
import llmCalibrationsRoutes from "../routes/llm-calibrations";
import membersRoutes from "../routes/members";
import metricsRoutes from "../routes/metrics";
import performanceRoutes from "../routes/performance";
import projectsRoutes from "../routes/projects";
import qcRoutes from "../routes/qc";
import queriesRoutes from "../routes/queries";
import querySetsRoutes from "../routes/query-sets";
import resampleRoutes from "../routes/resample";
import roundsRoutes from "../routes/rounds";
import routingReportRoutes from "../routes/routing-report";
import searchSourcesRoutes, {
  templatesApp as searchSourceTemplatesRoutes,
} from "../routes/search-sources";
import tasksRoutes from "../routes/tasks";
import tokensRoutes from "../routes/tokens";
import { dbFor, withServices, type AppEnv } from "./context";
import type { Services } from "./services";

/** True when Drizzle wrapped a failed D1 statement. The constructor-name
 * fallback covers a duplicate drizzle-orm copy in the bundle, where
 * `instanceof` would not match. */
function isDrizzleQueryError(err: unknown): err is DrizzleQueryError {
  return (
    err instanceof DrizzleQueryError ||
    (err instanceof Error &&
      err.constructor.name === "DrizzleQueryError" &&
      typeof (err as { query?: unknown }).query === "string")
  );
}

/** DrizzleQueryError's message embeds the bound parameters, and callers bind
 * API token hashes. Never log params or the cause chain: emit only the name,
 * the message with the `params: …` tail stripped, and the query text. */
function sanitizeError(err: unknown): unknown {
  if (!isDrizzleQueryError(err)) {
    return err;
  }
  const message = typeof err.message === "string"
    ? err.message.split("\nparams:")[0]
    : `Failed query: ${err.query}`;
  return {
    name: err.name,
    message,
    query: err.query,
  };
}

/** Assembles the Hono app around an injected services builder. The platform
 * entry (src/index.ts) supplies the Cloudflare implementation; tests can
 * inject fakes. Route modules are mounted once here, preserving paths and
 * order. */
export function createApp(
  buildServices: (
    bindings: Record<string, unknown>,
  ) => Services | Promise<Services>,
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("*", withServices(buildServices));

  app.onError((err, c) => {
    console.error(sanitizeError(err));
    return c.json({ error: "internal_server_error" }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  // Public: tells the frontend whether first-user setup is still open.
  app.get("/api/setup/status", async (c) => {
    const rows = await dbFor(c)
      .select({ id: setupState.id })
      .from(setupState)
      .limit(1);
    return c.json({ needsSetup: rows.length === 0 });
  });

  app.route("/api/auth", authRoutes);
  app.route("/api/tokens", tokensRoutes);
  // Public demo endpoints (status is world-readable; reset carries its own
  // bearer-token guard). Inert unless DEMO_MODE=true.
  app.route("/api/demo", demoRoutes);
  app.route("/api", membersRoutes);
  app.route("/api/projects", projectsRoutes);
  app.route("/api/projects/:id/queries", queriesRoutes);
  app.route("/api/projects/:id/query-sets", querySetsRoutes);
  app.route("/api/projects/:id/golden-tasks", goldenRoutes);
  app.route("/api/search-source-templates", searchSourceTemplatesRoutes);
  app.route("/api/projects/:id/search-sources", searchSourcesRoutes);
  app.route("/api/projects/:id/llm-configs", llmConfigsRoutes);
  app.route("/api/projects/:id/llm-calibrations", llmCalibrationsRoutes);
  app.route("/api", roundsRoutes);
  app.route("/api", qcRoutes);
  app.route("/api", routingReportRoutes);
  app.route("/api", metricsRoutes);
  app.route("/api", performanceRoutes);
  app.route("/api", resampleRoutes);
  app.route("/api", invalidationsRoutes);
  app.route("/api", tasksRoutes);
  app.route("/api", judgmentsRoutes);
  app.route("/api", examRoutes);
  app.route("/api", arbitrationRoutes);
  app.route("/api", auditRoutes);
  app.route("/api", exportRoutes);

  return app;
}
