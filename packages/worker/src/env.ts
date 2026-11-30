import type { FetchMessageBody } from "./judging/fetch-consumer";
import type { LlmMessageBody } from "./llm/annotate-consumer";

export interface Env {
  DB: D1Database;
  SESSIONS: KVNamespace;
  ASSETS: Fetcher;
  MASTER_KEY: string; // wrangler secret
  // M6 wrangler secret: 32-byte hex (64 chars) or base64 (44 chars) master
  // key for search-source credential encryption. Absent → credential writes
  // fail closed with 503 encryption_not_configured.
  CREDENTIAL_KEY?: string;
  // M6 queue producer: round creation enqueues one { round_id, query_id }
  // message per project query; consumed by src/judging/fetch-consumer.ts.
  // Optional in the type so minimal test envs keep compiling — wrangler.toml
  // always binds it and the round-creation route 503s when it is missing.
  SEARCH_FETCH?: Queue<FetchMessageBody>;
  // M7 queue producer: the judging hooks enqueue one { kind: 'pair', ... }
  // message per (pair, llm config) job; consumed by the llm-annotate
  // consumer (src/llm/annotate-consumer.ts). Optional in the type so minimal
  // test envs keep compiling — enqueueLlmJobs warns and returns 0 when it
  // is missing rather than blocking the import/fetch/rejudge main flow.
  LLM_ANNOTATE?: Queue<LlmMessageBody>;
  // M7: optional Workers AI binding for provider 'workers_ai' LLM configs.
  // Absent (e.g. local dev without the binding) → annotation attempts fail
  // as business error not_configured, never a crash.
  AI?: Ai;
  // Demo instance master switch, set only via the [env.demo] wrangler
  // environment. When !== "true" every demo feature (status/reset endpoints,
  // daily reseed cron, write guard) is inert — self-hosted deploys are
  // completely unaffected.
  DEMO_MODE?: string;
  // Bearer secret for the manual demo reset endpoint. Unset → the endpoint
  // answers 503 demo_reset_not_configured.
  DEMO_RESET_TOKEN?: string;
}
