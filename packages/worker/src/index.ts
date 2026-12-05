import type { Env } from "./env";
import {
  handleQueue,
  handleScheduled,
} from "./adapters/cloudflare/entry";
import { buildServices } from "./adapters/cloudflare/services";
import type { FetchMessageBody } from "./judging/fetch-consumer";
import { createApp } from "./runtime/app";

// The Cloudflare entry wires its adapter into the platform-neutral app
// factory; route assembly lives in src/runtime/app.ts. Queue and cron events
// are dispatched by the Cloudflare entry adapter.
const app = createApp((bindings) => buildServices(bindings as unknown as Env));

export { app };
export default {
  fetch: app.fetch,
  queue: (batch, env) =>
    handleQueue(batch as MessageBatch<FetchMessageBody>, env),
  scheduled: (event, env, ctx) => handleScheduled(event, env, ctx),
} satisfies ExportedHandler<Env>;
