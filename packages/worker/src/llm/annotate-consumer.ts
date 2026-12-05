// LLM annotation queue consumer (M7 Task 5).
//
// Wired to the LLM_ANNOTATE queue in wrangler.toml; the Cloudflare entry
// adapter dispatches batches by batch.queue. Each pair message is
// `{ kind: 'pair', round_id, pair_id, llm_config_id, job_id }` and
// corresponds to one llm_jobs row created by enqueueLlmJobs (Task 4).
//
// Per pair message (mirrors the M6 fetch consumer's error semantics):
//   1. Idempotency: a job already success/failed is acknowledged and
//      skipped — queue redelivery must not double-vote. A success job
//      re-attempts the (idempotent) vote resolution so a systemic failure
//      after the vote insert cannot strand the pair.
//   2. Business failures — LLM call errors, a disabled/deleted config
//      (llm_config_unavailable), missing CREDENTIAL_KEY with a stored api
//      key (encryption_not_configured), missing data — increment attempts,
//      mark the job failed with a sanitized error, and ACK: the job row IS
//      the retry state (no queue redelivery; Task 7's retry endpoint resets
//      the row). A pending job whose attempts already reached the cap is
//      permanently failed without another LLM call.
//   3. Systemic/infrastructure failures (including D1 errors during context
//      reads, the judgment INSERT, or bookkeeping) escape processMessage and
//      are handed back to the queue via message.retry().
//   4. On success the vote is written with a conditional INSERT … SELECT
//      (only while the pair is still pending/rating and no llm vote from
//      this config exists). A cascade primary then writes its durable routing
//      and any secondary job BEFORE success is marked; other modes keep the
//      original ordering. Finally resolvePairVotes + syncRoundStatus run —
//      the same convergence the human submit path uses.
//
// Golden messages `{ kind: 'golden', run_id, golden_task_id }` (Task 8)
// score one calibration item: the golden task's query text plus the
// project's LATEST product snapshot feed the same provider path as pairs
// (decrypt / dual provider / error classification). The model's confidence
// is stored on the item. A terminal item is acked without a second LLM call —
// but the (idempotent) run finalization is re-attempted so a crash between
// the item write and the run update cannot strand the run in 'running'.
// Finalization stores the run's weighted kappa, ECE and confidence gate
// (M9), computed over the terminal items. Business failures (LLM errors,
// disabled config, missing snapshot/task) mark the item failed with
// attempts+1; the run flips to done once no pending items remain (guarded
// UPDATE — concurrent finalizers are no-ops). Unknown messages and
// messages whose run/config row is gone (only reachable by hand-deletion —
// the API blocks both) are acked with a warning. API keys never reach the
// error column: LlmError messages are credential-sanitized by the provider,
// and credential/decryption failures are replaced with fixed strings.

import { and, desc, eq, sql } from "drizzle-orm";
import {
  CredentialError,
  decryptCredential,
  loadCredentialKey,
} from "../crypto/credentials";
import type { DrizzleDb } from "../db/client";
import {
  evalRounds,
  goldenTasks,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  llmJobs,
  pairs,
  productSnapshots,
  projects,
  queries,
} from "../db/schema";
import { parseLevels } from "../judging/grading";
import { weightedCohensKappa } from "../judging/kappa";
import { syncRoundStatus } from "../judging/round-status";
import { resolvePairVotes } from "../judging/votes";
import type { Services } from "../runtime/services";
import { computeEce, CONFIDENCE_GATE_MAX_ECE } from "./calibration-metrics";
import {
  parseRoundJudging,
  type LlmPairMessageBody,
  type RoundJudging,
} from "./enqueue";
import {
  annotateWithOpenAI,
  annotateWithWorkersAI,
  LlmError,
} from "./provider";
import { buildAnnotateVars, renderPrompt } from "./prompt";
import { routeCascadePrimaryVote } from "./routing";

type Db = DrizzleDb;

interface PairAnnotationResult {
  grade: number;
  reason: string;
  confidence: number | null;
  cascade: {
    judging: RoundJudging;
    projectId: string;
    category: string | null;
  } | null;
}

/** Schema-level retry policy (see llm_jobs in db/schema-judging.ts): a job
 *  whose attempts reach the cap is permanently failed — the consumer refuses
 *  to run it even if its status was manually reset to pending. */
export const MAX_LLM_ATTEMPTS = 3;

// ---------------------------------------------------------------------------
// fetch injection (same seam style as routes/search-sources.ts)
// ---------------------------------------------------------------------------

let fetchImpl: typeof fetch = fetch;

/** Test-only seam: replaces the fetch used for openai_compatible calls.
 *  Pass null to restore the global fetch. */
export function setLlmFetchImpl(impl: typeof fetch | null): void {
  fetchImpl = impl ?? fetch;
}

// ---------------------------------------------------------------------------
// batch types (structural — no @cloudflare/workers-types dependency needed
// at import time; the entry adapter passes the real batch object through)
// ---------------------------------------------------------------------------

export interface LlmGoldenMessageBody {
  kind: "golden";
  run_id: string;
  golden_task_id: string;
}

export type LlmMessageBody = LlmPairMessageBody | LlmGoldenMessageBody;

export interface LlmMessage {
  readonly body: LlmMessageBody;
  ack(): void;
  retry(): void;
}

export interface LlmBatch {
  readonly messages: readonly LlmMessage[];
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** A permanent annotation outcome caused by configuration or missing data.
 *  D1/driver exceptions deliberately do not use this type: they must escape
 *  to the queue's retry path rather than being recorded as business failures. */
class LlmAnnotationBusinessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmAnnotationBusinessError";
  }
}

function parseJsonColumn(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Stores a credential-free error message on the job row. LlmError messages
 *  are already sanitized by the provider (same policy as the search
 *  connector); credential failures are replaced with a fixed string. */
function sanitizedErrorMessage(error: unknown): string {
  if (error instanceof LlmError) return error.message;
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
  expectedAttempts: number,
): Promise<void> {
  await db
    .update(llmJobs)
    .set({ status, attempts, error, updatedAt: new Date() })
    // Do not let an in-flight message overwrite a retry's fresh generation.
    // Fallback deletion likewise makes this a no-op.
    .where(
      and(
        eq(llmJobs.id, jobId),
        eq(llmJobs.status, "pending"),
        eq(llmJobs.attempts, expectedAttempts),
      ),
    );
}

// ---------------------------------------------------------------------------
// message processing
// ---------------------------------------------------------------------------

/** Shared provider dispatch for both message kinds: workers_ai runs against
 *  the AI binding; openai_compatible decrypts the stored api key in memory
 *  first (encryption_not_configured when the master key is missing). Throws
 *  business errors (LlmError / CredentialError /
 *  LlmAnnotationBusinessError) — callers record them on the job/item row. */
async function callProvider(
  services: Services,
  config: typeof llmConfigs.$inferSelect,
  prompt: string,
  maxGrade: number,
  model = config.model,
): Promise<{ grade: number; reason: string; confidence: number | null }> {
  // model/prompt come from the job/run snapshot. endpoint/api_key/provider
  // deliberately remain live: credentials are never copied into queued work.
  if (config.provider === "workers_ai") {
    return annotateWithWorkersAI(services.workersAi, model, prompt, maxGrade);
  }
  // Unreachable through the API (create/patch enforce endpoint), but a
  // hand-edited row must fail as a business error, not a crash.
  if (config.endpoint === null) {
    throw new LlmAnnotationBusinessError("llm_config_unavailable");
  }
  let apiKey: string | null = null;
  if (config.apiKey !== null) {
    const key = await loadCredentialKey({
      CREDENTIAL_KEY: services.config.credentialKey,
    });
    if (!key) {
      throw new LlmAnnotationBusinessError("encryption_not_configured");
    }
    apiKey = await decryptCredential(key, config.apiKey);
  }
  return annotateWithOpenAI(
    { endpoint: config.endpoint, model, apiKey },
    prompt,
    maxGrade,
    fetchImpl,
  );
}

/** Runs the annotation for one job: loads the config and pair context,
 *  renders the prompt, calls the provider, and writes the vote with a
 *  conditional INSERT. Returns the vote, or null when the pair already left
 *  (pending, rating) — a success skip that must not call the LLM again.
 *  Throws business errors (recorded on the job row by the caller). */
async function annotatePair(
  db: Db,
  services: Services,
  job: typeof llmJobs.$inferSelect,
): Promise<PairAnnotationResult | null> {
  const configRows = await db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.id, job.llmConfigId))
    .limit(1);
  const config = configRows[0];
  // A config retired (disabled or deleted) between enqueue and consumption
  // is a business failure, never a crash.
  if (!config || config.enabled !== 1) {
    throw new LlmAnnotationBusinessError("llm_config_unavailable");
  }

  const ctxRows = await db
    .select({
      pair: pairs,
      snapshot: productSnapshots,
      query: queries,
      project: projects,
      roundConfig: evalRounds.config,
    })
    .from(pairs)
    .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
    .innerJoin(queries, eq(pairs.queryId, queries.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .innerJoin(projects, eq(evalRounds.projectId, projects.id))
    .where(eq(pairs.id, job.pairId))
    .limit(1);
  const ctx = ctxRows[0];
  if (!ctx) throw new LlmAnnotationBusinessError("pair not found");
  // The pair was resolved (or invalidated) while the job waited — the vote
  // is moot. Success skip: no LLM call, no vote, no resolution.
  if (ctx.pair.status !== "pending" && ctx.pair.status !== "rating") {
    return null;
  }

  const levels = parseLevels(ctx.project.gradingConfig);
  if (levels < 2 || levels > 5) {
    throw new LlmAnnotationBusinessError(
      `Unsupported grading levels: ${levels} (expected 2-5)`,
    );
  }
  const maxGrade = levels - 1;
  // 0009 snapshots are nullable only for legacy rows; pre-migration jobs keep
  // their historical live-config fallback. New jobs always carry both values.
  const prompt = renderPrompt(
    job.promptTemplate ?? config.promptTemplate,
    buildAnnotateVars({
      query: ctx.query.text,
      product: {
        title: ctx.snapshot.title,
        category: ctx.snapshot.category,
        price: ctx.snapshot.price,
        attrs: parseJsonColumn(ctx.snapshot.attrs),
      },
      levels,
    }),
  );

  const result = await callProvider(
    services,
    config,
    prompt,
    maxGrade,
    job.model ?? config.model,
  );

  // Conditional vote insert (idempotent redelivery): the vote lands only
  // while the pair is still pending/rating, no llm vote from this config
  // exists, and the SAME pending job generation is still live. Fallback
  // deletes jobs; retry resets failed attempts to zero. Either action makes
  // this in-flight provider result ineligible, so it cannot add a late vote.
  // The guard observes the same pre-transition state as the insert.
  // Column list is explicit (id, pair_id, assignment_id, source, grade,
  // reason, confidence, judge_id, llm_config_id, created_at) — llm votes
  // carry no assignment/judge. Missing model confidence remains NULL.
  await db.run(sql`
    INSERT INTO "judgments" (id, pair_id, assignment_id, source, grade, reason, confidence, judge_id, llm_config_id, created_at)
    SELECT ${crypto.randomUUID()}, ${job.pairId}, NULL, 'llm', ${result.grade}, ${result.reason}, ${result.confidence}, NULL, ${job.llmConfigId}, unixepoch()
    FROM "pairs"
    WHERE id = ${job.pairId} AND status IN ('pending', 'rating')
      AND NOT EXISTS (
        SELECT 1 FROM "judgments"
        WHERE pair_id = ${job.pairId} AND source = 'llm' AND llm_config_id = ${job.llmConfigId}
      )
      AND EXISTS (
        SELECT 1 FROM "llm_jobs"
        WHERE id = ${job.id} AND pair_id = ${job.pairId}
          AND round_id = ${job.roundId} AND llm_config_id = ${job.llmConfigId}
          AND status = 'pending' AND attempts = ${job.attempts}
      )
  `);
  const judging = parseRoundJudging(ctx.roundConfig);
  const isCascadePrimary =
    judging.mode === "llm_cascade" &&
    job.llmConfigId === judging.llm_config_ids[0];
  return {
    ...result,
    cascade: isCascadePrimary
      ? {
          judging,
          projectId: ctx.project.id,
          category: ctx.snapshot.category,
        }
      : null,
  };
}

async function processPairMessage(
  services: Services,
  db: Db,
  body: LlmPairMessageBody,
  knownCategoriesCache: Map<string, Promise<ReadonlySet<string>>>,
): Promise<void> {
  const jobRows = await db
    .select()
    .from(llmJobs)
    .where(eq(llmJobs.id, body.job_id))
    .limit(1);
  const job = jobRows[0];
  if (!job) return; // unknown job — nothing to do, ack via caller
  if (job.status !== "pending") {
    // Idempotent redelivery — the annotation is not repeated. A success job
    // re-attempts the vote resolution: a systemic failure after the vote
    // insert (job already success, pair stuck rating) is exactly the
    // scenario queue redelivery must recover. Both calls are idempotent.
    if (job.status === "success") {
      const resolution = await resolvePairVotes(db, job.pairId);
      if (resolution !== "waiting") {
        await syncRoundStatus(db, job.roundId);
      }
    }
    return;
  }

  // A pending job that already hit the attempt cap (e.g. manually reset by
  // mistake) is permanently failed without another LLM call.
  if (job.attempts >= MAX_LLM_ATTEMPTS) {
    await markJob(
      db,
      job.id,
      "failed",
      job.attempts,
      `LLM annotation attempts exhausted (${MAX_LLM_ATTEMPTS})`,
      job.attempts,
    );
    return;
  }

  const attempts = job.attempts + 1;

  // Phase 1: the annotation work. Business failures (LLM call errors,
  // disabled config, missing data) are caught and recorded on the job row.
  let vote: PairAnnotationResult | null = null;
  let failure: string | null = null;
  try {
    vote = await annotatePair(db, services, job);
  } catch (error) {
    if (
      !(error instanceof LlmError) &&
      !(error instanceof CredentialError) &&
      !(error instanceof LlmAnnotationBusinessError)
    ) {
      throw error;
    }
    failure = sanitizedErrorMessage(error);
  }

  // Phase 2: bookkeeping. Systemic failures here (D1 blips inside markJob /
  // resolvePairVotes / syncRoundStatus) escape to the caller, which hands
  // the message back to the queue via retry().
  if (failure !== null) {
    await markJob(db, job.id, "failed", attempts, failure, job.attempts);
    return;
  }
  // Cascade primary routing is part of the success commit: the stored vote
  // drives an idempotent routing row and any secondary job BEFORE success is
  // marked. Other modes retain the original success-then-resolution ordering.
  if (vote?.cascade) {
    await routeCascadePrimaryVote(
      db,
      services.queues.llmAnnotate,
      job,
      vote.cascade,
      knownCategoriesCache,
    );
  }
  // If resolution then fails systemically, redelivery sees a success job and
  // re-attempts only the idempotent resolution — never a second LLM call.
  await markJob(db, job.id, "success", attempts, null, job.attempts);
  if (vote === null) return; // pair already resolved — nothing to converge
  const resolution = await resolvePairVotes(db, job.pairId);
  if (resolution !== "waiting") {
    await syncRoundStatus(db, job.roundId);
  }
}

/** Runs one calibration item: loads the golden task context (query text,
 *  project grading levels) and the project's LATEST product snapshot for the
 *  task's product, renders the config's prompt and calls the provider.
 *  Returns the model's answer. Throws business errors (recorded on the item
 *  row by the caller). */
async function annotateGoldenItem(
  db: Db,
  services: Services,
  config: typeof llmConfigs.$inferSelect,
  run: typeof llmCalibrationRuns.$inferSelect,
  item: typeof llmCalibrationItems.$inferSelect,
): Promise<{ grade: number; reason: string; confidence: number | null }> {
  // A config retired between enqueue and consumption is a business failure
  // (same semantics as the pair branch), never a crash.
  if (config.enabled !== 1) {
    throw new LlmAnnotationBusinessError("llm_config_unavailable");
  }

  const ctxRows = await db
    .select({
      task: goldenTasks,
      queryText: queries.text,
      gradingConfig: projects.gradingConfig,
    })
    .from(goldenTasks)
    .innerJoin(queries, eq(goldenTasks.queryId, queries.id))
    .innerJoin(projects, eq(goldenTasks.projectId, projects.id))
    .where(eq(goldenTasks.id, item.goldenTaskId))
    .limit(1);
  const ctx = ctxRows[0];
  if (!ctx) throw new LlmAnnotationBusinessError("golden_task_not_found");

  // Latest snapshot for (project, product) — the same captured_at/id
  // ordering rule golden.ts uses for the bank list.
  const snapshotRows = await db
    .select()
    .from(productSnapshots)
    .where(
      and(
        eq(productSnapshots.projectId, ctx.task.projectId),
        eq(productSnapshots.productId, ctx.task.productId),
      ),
    )
    .orderBy(desc(productSnapshots.capturedAt), desc(productSnapshots.id))
    .limit(1);
  const snapshot = snapshotRows[0];
  if (!snapshot) throw new LlmAnnotationBusinessError("snapshot_not_found");

  const levels = parseLevels(ctx.gradingConfig);
  if (levels < 2 || levels > 5) {
    throw new LlmAnnotationBusinessError(
      `Unsupported grading levels: ${levels} (expected 2-5)`,
    );
  }
  const prompt = renderPrompt(
    // Null only on pre-0009 runs, which retain live-config compatibility.
    run.promptTemplate ?? config.promptTemplate,
    buildAnnotateVars({
      query: ctx.queryText,
      product: {
        title: snapshot.title,
        category: snapshot.category,
        price: snapshot.price,
        attrs: parseJsonColumn(snapshot.attrs),
      },
      levels,
    }),
  );
  return callProvider(services, config, prompt, levels - 1, run.model);
}

/** Flips the run to done once no pending items remain and stores the run's
 *  calibration summary. The status guard makes the update idempotent:
 *  redelivered messages and concurrent batch items re-running this check are
 *  no-ops, and the derived metrics are deterministic over the same items. */
async function finalizeRunIfComplete(db: Db, runId: string): Promise<void> {
  const pending = await db
    .select({ id: llmCalibrationItems.id })
    .from(llmCalibrationItems)
    .where(
      and(
        eq(llmCalibrationItems.runId, runId),
        eq(llmCalibrationItems.status, "pending"),
      ),
    )
    .limit(1);
  if (pending.length > 0) return;

  // maxGrade follows the project's grading scale (levels - 1). The join also
  // confirms the run still exists; a hand-deleted project leaves the run
  // untouched rather than storing metrics against a guessed scale.
  const contextRows = await db
    .select({ gradingConfig: projects.gradingConfig })
    .from(llmCalibrationRuns)
    .innerJoin(projects, eq(llmCalibrationRuns.projectId, projects.id))
    .where(eq(llmCalibrationRuns.id, runId))
    .limit(1);
  const context = contextRows[0];
  if (!context) return;

  const items = await db
    .select({
      expectedGrade: llmCalibrationItems.expectedGrade,
      llmGrade: llmCalibrationItems.llmGrade,
      correct: llmCalibrationItems.correct,
      confidence: llmCalibrationItems.confidence,
    })
    .from(llmCalibrationItems)
    .where(eq(llmCalibrationItems.runId, runId));

  const pairs: Array<[number, number]> = [];
  for (const item of items) {
    if (item.llmGrade !== null) {
      pairs.push([item.expectedGrade, item.llmGrade]);
    }
  }
  const maxGrade = parseLevels(context.gradingConfig) - 1;
  const kappa = weightedCohensKappa(pairs, maxGrade);
  const ece = computeEce(items);
  // No confidence coverage → no gate verdict. Otherwise the gate is 1 only
  // when the calibration error is within the threshold.
  const confidenceGate =
    ece === null ? null : ece <= CONFIDENCE_GATE_MAX_ECE ? 1 : 0;

  await db
    .update(llmCalibrationRuns)
    .set({
      status: "done",
      kappa,
      ece,
      confidenceGate,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(llmCalibrationRuns.id, runId),
        eq(llmCalibrationRuns.status, "running"),
      ),
    );
}

async function processGoldenMessage(
  services: Services,
  db: Db,
  body: LlmGoldenMessageBody,
): Promise<void> {
  const itemRows = await db
    .select()
    .from(llmCalibrationItems)
    .where(
      and(
        eq(llmCalibrationItems.runId, body.run_id),
        eq(llmCalibrationItems.goldenTaskId, body.golden_task_id),
      ),
    )
    .limit(1);
  const item = itemRows[0];
  if (!item) return; // unknown item — nothing to do, ack via caller
  if (item.status !== "pending") {
    // Idempotent redelivery — the item outcome stands, no second LLM call.
    // Re-attempt the (idempotent) run finalization: a systemic failure
    // between the item write and the run update is exactly the scenario
    // queue redelivery must recover, and a stranded 'running' run would
    // block the config's next calibration (409 calibration_running).
    await finalizeRunIfComplete(db, item.runId);
    return;
  }

  const runRows = await db
    .select()
    .from(llmCalibrationRuns)
    .where(eq(llmCalibrationRuns.id, item.runId))
    .limit(1);
  const run = runRows[0];
  if (!run) {
    console.warn(
      `llm consumer: calibration run ${item.runId} missing; skipping item ${item.id}`,
    );
    return;
  }
  const configRows = await db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.id, run.llmConfigId))
    .limit(1);
  const config = configRows[0];
  if (!config) {
    console.warn(
      `llm consumer: config ${run.llmConfigId} for run ${run.id} missing; skipping item ${item.id}`,
    );
    return;
  }

  const attempts = item.attempts + 1;
  let result: {
    grade: number;
    reason: string;
    confidence: number | null;
  } | null = null;
  let failure: string | null = null;
  try {
    result = await annotateGoldenItem(db, services, config, run, item);
  } catch (error) {
    if (
      !(error instanceof LlmError) &&
      !(error instanceof CredentialError) &&
      !(error instanceof LlmAnnotationBusinessError)
    ) {
      throw error;
    }
    failure = sanitizedErrorMessage(error);
  }

  // Bookkeeping. Systemic failures here escape to the caller, which hands
  // the message back to the queue via retry().
  if (failure !== null) {
    await db
      .update(llmCalibrationItems)
      .set({ status: "failed", attempts, error: failure, updatedAt: new Date() })
      .where(eq(llmCalibrationItems.id, item.id));
  } else if (result !== null) {
    await db
      .update(llmCalibrationItems)
      .set({
        status: "done",
        attempts,
        llmGrade: result.grade,
        correct: result.grade === item.expectedGrade ? 1 : 0,
        reason: result.reason,
        confidence: result.confidence,
        error: null,
        updatedAt: new Date(),
      })
      .where(eq(llmCalibrationItems.id, item.id));
  }
  await finalizeRunIfComplete(db, item.runId);
}

async function processMessage(
  services: Services,
  db: Db,
  body: LlmMessageBody,
  knownCategoriesCache: Map<string, Promise<ReadonlySet<string>>>,
): Promise<void> {
  const kind = (body as { kind?: unknown }).kind;
  if (kind === "pair") {
    await processPairMessage(
      services,
      db,
      body as LlmPairMessageBody,
      knownCategoriesCache,
    );
    return;
  }
  if (kind === "golden") {
    await processGoldenMessage(services, db, body as LlmGoldenMessageBody);
    return;
  }
  console.warn("llm consumer: unknown message kind", kind);
}

// ---------------------------------------------------------------------------
// exported entry points
// ---------------------------------------------------------------------------

/** Processes one llm-annotate batch. Message-level (business) outcomes are
 *  recorded on the llm_jobs row and acked — the job row is the retry state.
 *  Systemic/infrastructure failures escape processMessage and are handed
 *  back to the queue via retry(): redelivery covers transient outages, and
 *  jobs left pending after the queue exhausts max_retries are rescued by
 *  the annotate/retry endpoint's stale-pending sweep (Task 7). */
export async function handleLlmBatch(
  services: Services,
  batch: LlmBatch,
): Promise<void> {
  const db = services.db;
  // Historical categories are immutable for the duration of this batch. Cache
  // their in-flight load per (project, round), shared only by these messages.
  const knownCategoriesCache = new Map<string, Promise<ReadonlySet<string>>>();
  for (const message of batch.messages) {
    try {
      await processMessage(services, db, message.body, knownCategoriesCache);
    } catch (error) {
      // processMessage catches its own business failures; anything reaching
      // this guard is systemic (e.g. D1 unavailable inside markJob or the
      // vote resolution). Do NOT ack: retry() redelivers the message so a
      // transient outage cannot strand the job, and the batch continues
      // with the next message.
      console.error("llm consumer: message processing failed", error);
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
