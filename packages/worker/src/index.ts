import { DrizzleQueryError } from "drizzle-orm";
import { Hono } from "hono";
import type { Env } from "./env";
import { createDb } from "./db/client";
import {
  queue as searchFetchQueue,
  type FetchMessageBody,
} from "./judging/fetch-consumer";
import {
  queue as llmAnnotateQueue,
  type LlmMessageBody,
} from "./llm/annotate-consumer";
import { runHourlyRecovery } from "./judging/recovery";
import { DEMO_RESET_CRON, isDemoMode } from "./demo/gate";
import { seedDemoData } from "./demo/seed";
import { setupState } from "./db/schema";
import authRoutes from "./routes/auth";
import arbitrationRoutes from "./routes/arbitration";
import auditRoutes from "./routes/audit";
import demoRoutes from "./routes/demo";
import examRoutes from "./routes/exam";
import exportRoutes from "./routes/export";
import goldenRoutes from "./routes/golden";
import invalidationsRoutes from "./routes/invalidations";
import judgmentsRoutes from "./routes/judgments";
import llmConfigsRoutes from "./routes/llm-configs";
import llmCalibrationsRoutes from "./routes/llm-calibrations";
import membersRoutes from "./routes/members";
import metricsRoutes from "./routes/metrics";
import performanceRoutes from "./routes/performance";
import projectsRoutes from "./routes/projects";
import qcRoutes from "./routes/qc";
import queriesRoutes from "./routes/queries";
import querySetsRoutes from "./routes/query-sets";
import resampleRoutes from "./routes/resample";
import roundsRoutes from "./routes/rounds";
import routingReportRoutes from "./routes/routing-report";
import searchSourcesRoutes, {
  templatesApp as searchSourceTemplatesRoutes,
} from "./routes/search-sources";
import tasksRoutes from "./routes/tasks";
import tokensRoutes from "./routes/tokens";

const app = new Hono<{ Bindings: Env }>();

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

app.onError((err, c) => {
  console.error(sanitizeError(err));
  return c.json({ error: "internal_server_error" }, 500);
});

app.get("/api/health", (c) => c.json({ ok: true }));

// Public: tells the frontend whether first-user setup is still open.
app.get("/api/setup/status", async (c) => {
  const db = createDb(c.env);
  const rows = await db.select({ id: setupState.id }).from(setupState).limit(1);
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

// M6/M7: queue consumers live outside the Hono app — Workers dispatch queue
// events to the exported `queue` handler, which routes by queue name.
// search-fetch keeps its M6 consumer (src/judging/fetch-consumer.ts);
// llm-annotate is served by the M7 annotate consumer
// (src/llm/annotate-consumer.ts). Dispatch is explicit per queue: an
// unknown queue is acked (no infinite redelivery) and logged — it never
// falls through to a real consumer.
export { app };
export default {
  fetch: app.fetch,
  queue: async (batch, env) => {
    if (batch.queue === "search-fetch") {
      await searchFetchQueue.queue(batch as MessageBatch<FetchMessageBody>, env);
      return;
    }
    if (batch.queue === "llm-annotate") {
      await llmAnnotateQueue.queue(batch as MessageBatch<LlmMessageBody>, env);
      return;
    }
    console.error(`unknown queue: ${batch.queue}`);
    for (const message of batch.messages) {
      message.ack();
    }
  },
  // M8: hourly self-healing sweep (wrangler.toml [triggers]). Reclaims
  // assignments left unanswered past their TTL and unwedges pairs stuck at
  // 'submitted' without a judgment. The cron carries no tenant context, so
  // runHourlyRecovery scans table-wide and attributes audit rows per
  // project. waitUntil keeps the isolate alive until the sweep finishes.
  // The daily demo reseed shares this handler, dispatched on event.cron —
  // and only ever runs when the deployment opted into DEMO_MODE.
  scheduled: async (event, env, ctx) => {
    if (event.cron === DEMO_RESET_CRON) {
      if (isDemoMode(env)) {
        // A failed reseed must be observable — the instance stays degraded
        // until the next cron or a manual POST /api/demo/reset.
        ctx.waitUntil(
          seedDemoData(createDb(env)).catch((err) =>
            console.error("demo reseed failed", err),
          ),
        );
      }
      return;
    }
    if (event.cron === "7 * * * *") {
      ctx.waitUntil(runHourlyRecovery(createDb(env), new Date()));
    }
    // Unknown crons are ignored.
  },
} satisfies ExportedHandler<Env>;
