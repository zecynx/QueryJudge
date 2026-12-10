import { DrizzleQueryError } from "drizzle-orm";
import { Hono } from "hono";
import { setupState } from "../db/schema";
import arbitrationRoutes from "../routes/arbitration";
import auditRoutes from "../routes/audit";
import authRoutes from "../routes/auth";
import dashboardRoutes from "../routes/dashboard";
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

/** Registers the API surface at prefix-relative paths. Shared by both mounts:
 * `/v1` is the formal REST surface and `/api` a frozen compatibility alias,
 * so the two prefixes always expose exactly the same routes. */
function createApiApp(): Hono<AppEnv> {
  const api = new Hono<AppEnv>();

  api.get("/health", (c) => c.json({ ok: true }));

  // Public: tells the frontend whether first-user setup is still open.
  api.get("/setup/status", async (c) => {
    const rows = await dbFor(c)
      .select({ id: setupState.id })
      .from(setupState)
      .limit(1);
    return c.json({ needsSetup: rows.length === 0 });
  });

  api.route("/auth", authRoutes);
  api.route("/tokens", tokensRoutes);
  // Public demo endpoints (status is world-readable; reset carries its own
  // bearer-token guard). Inert unless DEMO_MODE=true.
  api.route("/demo", demoRoutes);
  api.route("/", membersRoutes);
  api.route("/projects", projectsRoutes);
  api.route("/projects/:id/queries", queriesRoutes);
  api.route("/projects/:id/query-sets", querySetsRoutes);
  api.route("/projects/:id/golden-tasks", goldenRoutes);
  api.route("/search-source-templates", searchSourceTemplatesRoutes);
  api.route("/projects/:id/search-sources", searchSourcesRoutes);
  api.route("/projects/:id/llm-configs", llmConfigsRoutes);
  api.route("/projects/:id/llm-calibrations", llmCalibrationsRoutes);
  api.route("/", roundsRoutes);
  api.route("/", dashboardRoutes);
  api.route("/", qcRoutes);
  api.route("/", routingReportRoutes);
  api.route("/", metricsRoutes);
  api.route("/", performanceRoutes);
  api.route("/", resampleRoutes);
  api.route("/", invalidationsRoutes);
  api.route("/", tasksRoutes);
  api.route("/", judgmentsRoutes);
  api.route("/", examRoutes);
  api.route("/", arbitrationRoutes);
  api.route("/", auditRoutes);
  api.route("/", exportRoutes);

  return api;
}

/** Assembles the Hono app around an injected services builder. The platform
 * entry (src/index.ts) supplies the Cloudflare implementation; tests can
 * inject fakes. The API app is mounted once here, preserving paths and order,
 * and reused for both versioned prefixes. */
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

  const api = createApiApp();
  app.route("/v1", api);
  app.route("/api", api);

  return app;
}
