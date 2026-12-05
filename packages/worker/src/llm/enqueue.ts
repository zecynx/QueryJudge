// LLM annotation job enqueue (M7 Task 4).
//
// Shared by the three hooks that move pairs into pending:
//   1. rounds.ts import-results (after detectReuse),
//   2. fetch-consumer.ts finalizeRoundIfComplete (after detectReuse),
//   3. invalidations.ts rejudge (pairs returned to pending).
//
// For a round whose config.judging names LLM configs, one llm_jobs row per
// (pending pair × config) is created — snapshotting the config's current
// model, prompt template, and prompt_version — and one message per job goes to
// the LLM_ANNOTATE queue. Rows are always written before their messages so a
// consumer never sees a message whose job row does not exist (the same
// ordering round creation uses for fetch jobs).
//
// Best-effort by design: a missing queue binding or a disabled/deleted
// config downgrades to a warning and never blocks the import/fetch/rejudge
// main flow.

import { and, eq, inArray } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { evalRounds, llmConfigs, llmJobs, pairs } from "@queryjudge/core/db/schema";
import type { JobQueue } from "../runtime/services";
import type { LlmMessageBody } from "./annotate-consumer";

/** Queue message produced here; Task 5's annotate consumer parses it. */
export interface LlmPairMessageBody {
  kind: "pair";
  round_id: string;
  pair_id: string;
  llm_config_id: string;
  job_id: string;
}

export interface CascadeRouting {
  confidence_threshold: number;
  audit_ratio: number;
  confidence_trigger: boolean;
  new_category_ratio: number;
  slice_categories: string[];
}

export const DEFAULT_CASCADE_ROUTING: CascadeRouting = {
  confidence_threshold: 0.8,
  audit_ratio: 0.1,
  confidence_trigger: true,
  new_category_ratio: 1.0,
  slice_categories: [],
};

export interface RoundJudging {
  mode: "human" | "human_llm" | "llm_panel" | "llm_cascade";
  llm_config_ids: string[];
  routing: CascadeRouting;
}

function parseCascadeRouting(raw: unknown): CascadeRouting {
  const routing: CascadeRouting = { ...DEFAULT_CASCADE_ROUTING };
  if (raw !== null && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (
      typeof obj.confidence_threshold === "number" &&
      obj.confidence_threshold > 0 &&
      obj.confidence_threshold <= 1
    ) {
      routing.confidence_threshold = obj.confidence_threshold;
    }
    if (
      typeof obj.audit_ratio === "number" &&
      obj.audit_ratio >= 0 &&
      obj.audit_ratio <= 1
    ) {
      routing.audit_ratio = obj.audit_ratio;
    }
    if (typeof obj.confidence_trigger === "boolean") {
      routing.confidence_trigger = obj.confidence_trigger;
    }
    if (
      typeof obj.new_category_ratio === "number" &&
      obj.new_category_ratio >= 0 &&
      obj.new_category_ratio <= 1
    ) {
      routing.new_category_ratio = obj.new_category_ratio;
    }
    if (
      Array.isArray(obj.slice_categories) &&
      obj.slice_categories.length <= 50 &&
      obj.slice_categories.every((c) => typeof c === "string")
    ) {
      routing.slice_categories = obj.slice_categories as string[];
    }
  }
  return routing;
}

/** Reads config.judging from an eval_rounds.config JSON string. Rounds
 *  created before M7 carry no judging key and read as the human default, so
 *  legacy rounds are naturally equivalent to explicit human rounds. */
export function parseRoundJudging(config: string): RoundJudging {
  try {
    const parsed: unknown = JSON.parse(config);
    if (parsed !== null && typeof parsed === "object") {
      const judging = (parsed as { judging?: unknown }).judging;
      if (judging !== null && typeof judging === "object") {
        const j = judging as {
          mode?: unknown;
          llm_config_ids?: unknown;
          routing?: unknown;
        };
        if (
          j.mode === "human" ||
          j.mode === "human_llm" ||
          j.mode === "llm_panel" ||
          j.mode === "llm_cascade"
        ) {
          const ids = Array.isArray(j.llm_config_ids)
            ? j.llm_config_ids.filter(
                (id): id is string => typeof id === "string",
              )
            : [];
          return {
            mode: j.mode,
            llm_config_ids: ids,
            routing:
              j.mode === "llm_cascade"
                ? parseCascadeRouting(j.routing)
                : { ...DEFAULT_CASCADE_ROUTING },
          };
        }
      }
    }
  } catch {
    // fall through
  }
  return {
    mode: "human",
    llm_config_ids: [],
    routing: { ...DEFAULT_CASCADE_ROUTING },
  };
}

// llm_jobs inserts emit 11 bound columns per row (7 provided + status,
// attempts, created_at, updated_at defaults inlined by drizzle; error stays
// NULL): 9 rows × 11 = 99 variables, under D1's 100 cap.
const INSERT_CHUNK_SIZE = 9;
// inArray bind cap for the optional pair-id filter (plus round/status binds).
const PAIR_ID_CHUNK_SIZE = 90;
// Queue sendBatch accepts at most 100 messages per call.
const SEND_CHUNK_SIZE = 100;

/**
 * Enqueues LLM annotation jobs for a round's pending pairs and returns the
 * number of jobs created. Returns 0 — without writing anything — when the
 * round judges human-only (or predates judging config), the LLM_ANNOTATE
 * binding is missing, every configured LLM is disabled/deleted, or every
 * (pair, config) job already exists. pairIds optionally narrows the pending
 * pairs considered (the rejudge hook passes the pairs it just transitioned).
 */
export async function enqueueLlmJobs(
  db: DrizzleDb,
  queue: JobQueue<LlmMessageBody> | undefined,
  roundId: string,
  pairIds?: string[],
): Promise<number> {
  const roundRows = await db
    .select({ config: evalRounds.config })
    .from(evalRounds)
    .where(eq(evalRounds.id, roundId))
    .limit(1);
  const round = roundRows[0];
  if (!round) return 0;
  const judging = parseRoundJudging(round.config);
  if (judging.mode === "human" || judging.llm_config_ids.length === 0) {
    return 0;
  }

  if (!queue) {
    console.warn(
      `llm enqueue: LLM_ANNOTATE binding missing; skipping round ${roundId}`,
    );
    return 0;
  }

  // A config retired (disabled or deleted) between round creation and this
  // hook is skipped with a warning — it must not block the round.
  // llm_cascade only enqueues the primary config here; the secondary job is
  // created later by the cascade routing hook (Task 3).
  const configIdsToUse =
    judging.mode === "llm_cascade"
      ? judging.llm_config_ids.slice(0, 1)
      : judging.llm_config_ids;
  const configRows = await db
    .select()
    .from(llmConfigs)
    .where(inArray(llmConfigs.id, configIdsToUse));
  const configById = new Map(configRows.map((row) => [row.id, row]));
  const usable = configIdsToUse.flatMap((id) => {
    const row = configById.get(id);
    if (!row) {
      console.warn(`llm enqueue: config ${id} no longer exists; skipping`);
      return [];
    }
    if (row.enabled !== 1) {
      console.warn(`llm enqueue: config ${id} is disabled; skipping`);
      return [];
    }
    return [row];
  });
  if (usable.length === 0) return 0;

  // Candidate pairs: pending in this round, optionally narrowed to the ids
  // the caller just transitioned. The inArray filter is chunked under the
  // D1 bind cap.
  const baseConditions = [
    eq(pairs.roundId, roundId),
    eq(pairs.status, "pending"),
  ];
  let pendingPairs: Array<{ id: string }>;
  if (pairIds !== undefined) {
    const unique = [...new Set(pairIds)];
    if (unique.length === 0) return 0;
    pendingPairs = [];
    for (let i = 0; i < unique.length; i += PAIR_ID_CHUNK_SIZE) {
      const rows = await db
        .select({ id: pairs.id })
        .from(pairs)
        .where(
          and(
            ...baseConditions,
            inArray(pairs.id, unique.slice(i, i + PAIR_ID_CHUNK_SIZE)),
          ),
        );
      pendingPairs.push(...rows);
    }
  } else {
    pendingPairs = await db
      .select({ id: pairs.id })
      .from(pairs)
      .where(and(...baseConditions));
  }
  if (pendingPairs.length === 0) return 0;

  // Dedup on the llm_jobs unique key (round, pair, config): re-running the
  // hook (e.g. a second import into the same draft) never double-enqueues.
  const existingJobs = await db
    .select({ pairId: llmJobs.pairId, llmConfigId: llmJobs.llmConfigId })
    .from(llmJobs)
    .where(eq(llmJobs.roundId, roundId));
  const existing = new Set(
    existingJobs.map((j) => `${j.pairId}|${j.llmConfigId}`),
  );

  const newJobs: Array<{
    id: string;
    roundId: string;
    pairId: string;
    llmConfigId: string;
    promptVersion: number;
    model: string;
    promptTemplate: string;
  }> = [];
  for (const pair of pendingPairs) {
    for (const config of usable) {
      if (existing.has(`${pair.id}|${config.id}`)) continue;
      newJobs.push({
        id: crypto.randomUUID(),
        roundId,
        pairId: pair.id,
        llmConfigId: config.id,
        promptVersion: config.promptVersion,
        model: config.model,
        promptTemplate: config.promptTemplate,
      });
    }
  }
  if (newJobs.length === 0) return 0;

  // Rows first, then messages: a consumer must never see a message whose
  // job row does not exist yet.
  for (let i = 0; i < newJobs.length; i += INSERT_CHUNK_SIZE) {
    await db.insert(llmJobs).values(newJobs.slice(i, i + INSERT_CHUNK_SIZE));
  }
  const messages = newJobs.map((job) => ({
    body: {
      kind: "pair" as const,
      round_id: roundId,
      pair_id: job.pairId,
      llm_config_id: job.llmConfigId,
      job_id: job.id,
    },
  }));
  for (let i = 0; i < messages.length; i += SEND_CHUNK_SIZE) {
    await queue.sendBatch(messages.slice(i, i + SEND_CHUNK_SIZE));
  }
  return newJobs.length;
}
