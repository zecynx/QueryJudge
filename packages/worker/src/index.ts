import type { Env } from "./env";
import { buildServices } from "./adapters/cloudflare/services";
import { createApp } from "./runtime/app";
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

// The Cloudflare entry wires its adapter into the platform-neutral app
// factory; route assembly lives in src/runtime/app.ts.
const app = createApp((bindings) => buildServices(bindings as unknown as Env));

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
      // TODO(task-7): route through the entry adapter instead of building
      // services inline here.
      const services = buildServices(env);
      if (isDemoMode(services.config)) {
        // A failed reseed must be observable — the instance stays degraded
        // until the next cron or a manual POST /api/demo/reset.
        ctx.waitUntil(
          seedDemoData(services.db, services.passwords).catch((err) =>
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
