// Search-fetch queue consumer (M6 Task 5).
//
// Wired to the SEARCH_FETCH queue in wrangler.toml; the Cloudflare entry
// adapter dispatches batches here. Each message is `{ round_id, query_id }`
// and corresponds to one fetch_jobs row created when the round was created
// against a search source.
//
// Per message:
//   1. Idempotency: a job already success/failed is acknowledged and
//      skipped — queue redelivery must not double-persist.
//   2. Load round + source + query; decrypt the source credential (Task 2);
//      fetch results through the Task 3 REST connector; persist snapshots/
//      pairs via persistQueryResults (same semantics as import-results).
//   3. Success → job status='success', attempts+1. Message-level failure →
//      attempts+1, status='failed', sanitized error stored, and the message
//      is ACKed: for business failures the fetch_jobs row IS the retry
//      state (no queue redelivery; manual retry resets the row).
//      Systemic/infrastructure failures (e.g. D1 errors inside markJob or
//      finalizeRoundIfComplete) escape processMessage and are instead
//      handed back to the queue via retry() — redelivery covers transient
//      outages; jobs still stranded after max_retries are rescued by the
//      fetch/retry endpoint's stale-pending sweep.
//   4. After EVERY message, when the round has no pending jobs left, run
//      detectReuse once, enqueue LLM annotation jobs for the pairs that
//      stayed pending (M7), and flip status collecting → draft (also when
//      every job failed — the PM sees the failures via progress.fetch).
//
// Credentials never reach the error column: connector errors are sanitized
// by the connector; decryption/key errors are replaced with a fixed string.

import { and, count, eq } from "drizzle-orm";
import { ConnectorError, fetchProducts } from "../connector/rest";
import {
  CredentialError,
  decryptCredential,
  loadCredentialKey,
} from "../crypto/credentials";
import type { Database } from "../db/client";
import {
  evalRounds,
  fetchJobs,
  projects,
  queries,
  searchSources,
} from "@queryjudge/core/db/schema";
import type { LlmMessageBody } from "../llm/annotate-consumer";
import { enqueueLlmJobs, parseRoundJudging } from "../llm/enqueue";
import type { JobQueue, Services } from "../runtime/services";
import { persistQueryResults } from "./persist-pairs";
import { detectReuse } from "./reuse";

type Db = Database;

/** Schema-level retry policy (see fetch_jobs in db/schema-judging.ts): a job
 *  whose attempts reach the cap is permanently failed — the consumer refuses
 *  to run it even if its status was manually reset to pending. */
export const MAX_FETCH_ATTEMPTS = 3;

// ---------------------------------------------------------------------------
// fetch injection (same seam style as routes/search-sources.ts)
// ---------------------------------------------------------------------------

let fetchImpl: typeof fetch = fetch;

/** Test-only seam: replaces the fetch used by the consumer. Pass null to
 *  restore the global fetch. */
export function setConsumerFetchImpl(impl: typeof fetch | null): void {
  fetchImpl = impl ?? fetch;
}

// ---------------------------------------------------------------------------
// batch types (structural — the entry adapter passes the real batch object
// through, so no platform batch type declarations are needed at import time)
// ---------------------------------------------------------------------------

export interface FetchMessageBody {
  round_id: string;
  query_id: string;
}

export interface FetchMessage {
  readonly body: FetchMessageBody;
  ack(): void;
  retry(): void;
}

export interface FetchBatch {
  readonly messages: readonly FetchMessage[];
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

interface StoredAuth {
  type: string;
  name: string;
  value: string;
}

/** Mirrors routes/search-sources.ts: defensive parse, unknown shapes
 *  degrade to type 'none' (no secret). */
function parseStoredAuth(raw: string): StoredAuth {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      return {
        type: typeof record.type === "string" ? record.type : "none",
        name: typeof record.name === "string" ? record.name : "",
        value: typeof record.value === "string" ? record.value : "",
      };
    }
  } catch {
    // fall through
  }
  return { type: "none", name: "", value: "" };
}

function parseFingerprintFields(raw: string): string[] {
  const fallback = ["title", "category", "image_url", "price"];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((f) => typeof f === "string")) {
      return parsed;
    }
  } catch {
    // Keep the default on malformed config.
  }
  return fallback;
}

function parseJsonColumn(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Stores a credential-free error message on the job row. Connector
 *  messages are already sanitized (rest.ts scrubs the secret); anything
 *  else that could plausibly embed key/credential material is replaced
 *  with a fixed string. */
function sanitizedErrorMessage(error: unknown): string {
  if (error instanceof ConnectorError) return error.message;
  if (error instanceof CredentialError) {
    return "Credential could not be decrypted or key is not configured";
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}

async function markJob(
  db: Db,
  jobId: string,
  status: "success" | "failed",
  attempts: number,
  error: string | null,
): Promise<void> {
  await db
    .update(fetchJobs)
    .set({ status, attempts, error, updatedAt: new Date() })
    .where(eq(fetchJobs.id, jobId));
}

/** When the round's fetch jobs are all resolved (pending count 0), run
 *  reuse detection over the newly-created pairs, enqueue LLM annotation
 *  jobs for the pairs that stayed pending (M7 — no-op for human rounds),
 *  and release the round from collecting to draft. Safe to call after every
 *  message: re-runs before completion see pending > 0 and return
 *  immediately; on an already-draft round (e.g. a redelivered message) it
 *  is a cheap no-op.
 *
 *  Exported for the fetch/retry endpoint's endgame rescue: a round stuck
 *  collecting with every job resolved has no retryable job to redispatch,
 *  so the endpoint re-runs this finalize directly (M6 final-review item). */
export async function finalizeRoundIfComplete(
  db: Db,
  llmQueue: JobQueue<LlmMessageBody> | undefined,
  roundId: string,
): Promise<void> {
  const pending = await db
    .select({ n: count() })
    .from(fetchJobs)
    .where(and(eq(fetchJobs.roundId, roundId), eq(fetchJobs.status, "pending")));
  if (pending[0].n > 0) return;

  // detectReuse only has work to do when the round is actually being
  // released; skip it on redeliveries that arrive after the flip.
  const roundRows = await db
    .select({ status: evalRounds.status })
    .from(evalRounds)
    .where(eq(evalRounds.id, roundId))
    .limit(1);
  if (roundRows[0]?.status !== "collecting") return;

  await detectReuse(db, roundId);
  await enqueueLlmJobs(db, llmQueue, roundId);
  await db
    .update(evalRounds)
    .set({ status: "draft" })
    .where(and(eq(evalRounds.id, roundId), eq(evalRounds.status, "collecting")));
}

// ---------------------------------------------------------------------------
// message processing
// ---------------------------------------------------------------------------

async function processMessage(
  services: Services,
  db: Db,
  body: FetchMessageBody,
): Promise<void> {
  const jobRows = await db
    .select()
    .from(fetchJobs)
    .where(
      and(eq(fetchJobs.roundId, body.round_id), eq(fetchJobs.queryId, body.query_id)),
    )
    .limit(1);
  const job = jobRows[0];
  if (!job) return; // unknown job — nothing to do, ack via caller
  if (job.status !== "pending") {
    // Idempotent redelivery — the fetch work is not repeated. The round
    // finalize IS re-attempted: a systemic failure during the first
    // finalize (job already resolved, round stuck collecting) is exactly
    // the scenario queue redelivery must recover.
    await finalizeRoundIfComplete(
      db,
      services.queues.llmAnnotate,
      body.round_id,
    );
    return;
  }

  // A pending job that already hit the attempt cap (e.g. manually reset by
  // mistake) is permanently failed without another fetch.
  if (job.attempts >= MAX_FETCH_ATTEMPTS) {
    await markJob(
      db,
      job.id,
      "failed",
      job.attempts,
      `Fetch attempts exhausted (${MAX_FETCH_ATTEMPTS})`,
    );
    await finalizeRoundIfComplete(
      db,
      services.queues.llmAnnotate,
      body.round_id,
    );
    return;
  }

  const attempts = job.attempts + 1;

  try {
    const roundRows = await db
      .select({ round: evalRounds, project: projects })
      .from(evalRounds)
      .innerJoin(projects, eq(evalRounds.projectId, projects.id))
      .where(eq(evalRounds.id, body.round_id))
      .limit(1);
    const round = roundRows[0];
    if (!round) throw new Error("round not found");
    if (!round.round.searchSourceId) throw new Error("round has no search source");

    const sourceRows = await db
      .select()
      .from(searchSources)
      .where(eq(searchSources.id, round.round.searchSourceId))
      .limit(1);
    const source = sourceRows[0];
    if (!source) throw new Error("search source not found");

    const queryRows = await db
      .select()
      .from(queries)
      .where(eq(queries.id, body.query_id))
      .limit(1);
    const query = queryRows[0];
    if (!query) throw new Error("query not found");

    // Decrypt the source credential (type 'none' carries no secret).
    const stored = parseStoredAuth(source.authConfig);
    const authType =
      stored.type === "header" || stored.type === "query"
        ? stored.type
        : "none";
    let secret = "";
    if (authType !== "none") {
      const key = await loadCredentialKey({
        CREDENTIAL_KEY: services.config.credentialKey,
      });
      if (!key) {
        throw new CredentialError("Credential key is not configured");
      }
      secret = await decryptCredential(key, stored.value);
    }

    const config =
      round.round.config && round.round.config !== "{}"
        ? (parseJsonColumn(round.round.config) as Record<string, unknown> | null)
        : null;
    const topNRaw = config?.top_n;
    const topN =
      typeof topNRaw === "number" && Number.isInteger(topNRaw) && topNRaw >= 1
        ? Math.min(topNRaw, 100)
        : 20;

    const items = await fetchProducts(fetchImpl, {
      endpoint: source.endpoint,
      auth: { type: authType, name: stored.name, value: secret },
      requestTpl: parseJsonColumn(source.requestTpl),
      responseMap: parseJsonColumn(source.responseMap),
      queryText: query.text,
      topN,
    });

    // M7: human=2, human_llm=1, llm_panel/llm_cascade=0. Panel/cascade pairs
    // must not be dispatched to humans unless annotate/fallback explicitly
    // demotes them.
    const judgingMode = parseRoundJudging(round.round.config).mode;
    const humanVotesRequired =
      judgingMode === "llm_panel" || judgingMode === "llm_cascade"
        ? 0
        : judgingMode === "human_llm"
          ? 1
          : 2;
    await persistQueryResults(
      db,
      round.round,
      query,
      items,
      parseFingerprintFields(round.project.fingerprintFields),
      humanVotesRequired,
    );

    await markJob(db, job.id, "success", attempts, null);
  } catch (error) {
    await markJob(db, job.id, "failed", attempts, sanitizedErrorMessage(error));
  } finally {
    await finalizeRoundIfComplete(
      db,
      services.queues.llmAnnotate,
      body.round_id,
    );
  }
}

// ---------------------------------------------------------------------------
// exported entry points
// ---------------------------------------------------------------------------

/** Processes one search-fetch batch. Message-level (business) outcomes are
 *  recorded on the fetch_jobs row and acked — the job row is the retry
 *  state. Systemic/infrastructure failures escape processMessage and are
 *  handed back to the queue via retry(): redelivery covers transient
 *  outages (e.g. a D1 blip failing a whole batch), and jobs left pending
 *  after the queue exhausts max_retries are rescued by the fetch/retry
 *  endpoint's stale-pending sweep. */
export async function handleFetchBatch(
  services: Services,
  batch: FetchBatch,
): Promise<void> {
  const db = services.db;
  for (const message of batch.messages) {
    try {
      await processMessage(services, db, message.body);
    } catch (error) {
      // processMessage catches its own business failures; anything reaching
      // this guard is systemic (e.g. D1 unavailable inside markJob or
      // finalizeRoundIfComplete). Do NOT ack: retry() redelivers the message
      // so a transient outage cannot strand the round, and the batch
      // continues with the next message.
      console.error("fetch consumer: message processing failed", error);
      if (typeof message.retry === "function") {
        message.retry();
      } else {
        // Structural mocks that never expected a retry: fail loudly rather
        // than silently dropping the message.
        throw error;
      }
      continue;
    }
    message.ack();
  }
}
