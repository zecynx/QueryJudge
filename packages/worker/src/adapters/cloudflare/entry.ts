// Cloudflare entry handlers for events that live outside the Hono app:
// queue consumers and cron triggers. index.ts only wires these functions to
// the Workers exports; dispatch policy and binding access stay here.

import { DEMO_RESET_CRON, isDemoMode } from "../../demo/gate";
import { seedDemoData } from "../../demo/seed";
import type { Env } from "../../env";
import {
  handleFetchBatch,
  type FetchMessageBody,
} from "../../judging/fetch-consumer";
import { runHourlyRecovery } from "../../judging/recovery";
import {
  handleLlmBatch,
  type LlmMessageBody,
} from "../../llm/annotate-consumer";
import { buildServices } from "./services";

/** wrangler.toml [triggers] hourly self-healing sweep. */
const HOURLY_RECOVERY_CRON = "7 * * * *";

// M6/M7: Workers dispatch queue events to the exported `queue` handler,
// which routes by queue name. Dispatch is explicit per queue: an unknown
// queue is acked (no infinite redelivery) and logged — it never falls
// through to a real consumer.
export async function handleQueue(
  batch: MessageBatch<FetchMessageBody> | MessageBatch<LlmMessageBody>,
  env: Env,
): Promise<void> {
  if (batch.queue === "search-fetch") {
    await handleFetchBatch(
      buildServices(env),
      batch as MessageBatch<FetchMessageBody>,
    );
    return;
  }
  if (batch.queue === "llm-annotate") {
    await handleLlmBatch(
      buildServices(env),
      batch as MessageBatch<LlmMessageBody>,
    );
    return;
  }
  console.error(`unknown queue: ${batch.queue}`);
  for (const message of batch.messages) {
    message.ack();
  }
}

// M8: hourly self-healing sweep reclaims assignments left unanswered past
// their TTL and unwedges pairs stuck at 'submitted' without a judgment. The
// cron carries no tenant context, so runHourlyRecovery scans table-wide and
// attributes audit rows per project. waitUntil keeps the isolate alive until
// the sweep finishes. The daily demo reseed shares this handler, dispatched
// on event.cron — and only ever runs when the deployment opted into
// DEMO_MODE.
export async function handleScheduled(
  event: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  if (event.cron === DEMO_RESET_CRON) {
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
  if (event.cron === HOURLY_RECOVERY_CRON) {
    ctx.waitUntil(runHourlyRecovery(buildServices(env).db, new Date()));
  }
  // Unknown crons are ignored.
}
