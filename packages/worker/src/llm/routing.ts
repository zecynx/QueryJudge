import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import {
  evalRounds,
  judgments,
  llmCalibrationRuns,
  llmCascadeRoutings,
  llmConfigs,
  llmJobs,
  pairs,
  productSnapshots,
} from "../db/schema";
import type { JobQueue } from "../runtime/services";
import type { LlmMessageBody } from "./annotate-consumer";
import type { CascadeRouting, RoundJudging } from "./enqueue";

export type RoutingTrigger = "confidence" | "slice" | "audit";

export interface RoutingDecision {
  decision: "finalize_single" | "escalate";
  triggers: RoutingTrigger[];
}

/** Maps the first four SHA-256 bytes (big-endian uint32) onto [0, 1). */
export async function hashToUnitInterval(input: string): Promise<number> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return new DataView(digest).getUint32(0, false) / 0x1_0000_0000;
}

/** Deterministic cascade routing. Every hit trigger is reported in contract
 *  order; any one of them escalates the pair to the secondary config. */
export async function decideCascadeRouting(args: {
  pairId: string;
  roundId: string;
  confidence: number | null;
  routing: CascadeRouting;
  confidenceGatePassed: boolean;
  category: string | null;
  knownCategories: ReadonlySet<string>;
}): Promise<RoutingDecision> {
  const {
    pairId,
    roundId,
    confidence,
    routing,
    confidenceGatePassed,
    category,
    knownCategories,
  } = args;
  const triggers: RoutingTrigger[] = [];

  if (
    routing.confidence_trigger &&
    confidence !== null &&
    confidence < routing.confidence_threshold &&
    confidenceGatePassed
  ) {
    triggers.push("confidence");
  }

  let sliceHit = category !== null && routing.slice_categories.includes(category);
  if (
    !sliceHit &&
    category !== null &&
    !knownCategories.has(category) &&
    routing.new_category_ratio > 0
  ) {
    const sample = await hashToUnitInterval(`${pairId}|${roundId}|newcat`);
    sliceHit = sample < routing.new_category_ratio;
  }
  if (sliceHit) triggers.push("slice");

  if (routing.audit_ratio > 0) {
    const sample = await hashToUnitInterval(`${pairId}|${roundId}`);
    if (sample < routing.audit_ratio) triggers.push("audit");
  }

  return {
    decision: triggers.length > 0 ? "escalate" : "finalize_single",
    triggers,
  };
}

/** The confidence trigger is unlocked only by the latest done calibration for
 *  the config's current model and prompt version. Missing, stale, failed, or
 *  gate-less runs all fail closed. */
export async function getConfidenceGatePassed(
  db: DrizzleDb,
  config: { id: string; model: string; promptVersion: number },
): Promise<boolean> {
  const runs = await db
    .select({ confidenceGate: llmCalibrationRuns.confidenceGate })
    .from(llmCalibrationRuns)
    .where(
      and(
        eq(llmCalibrationRuns.llmConfigId, config.id),
        eq(llmCalibrationRuns.model, config.model),
        eq(llmCalibrationRuns.promptVersion, config.promptVersion),
        eq(llmCalibrationRuns.status, "done"),
      ),
    )
    .orderBy(desc(llmCalibrationRuns.createdAt), desc(llmCalibrationRuns.id))
    .limit(1);
  return runs[0]?.confidenceGate === 1;
}

async function loadKnownCategories(
  db: DrizzleDb,
  projectId: string,
  roundId: string,
): Promise<ReadonlySet<string>> {
  const rows = await db
    .selectDistinct({ category: productSnapshots.category })
    .from(pairs)
    .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
    .innerJoin(evalRounds, eq(pairs.roundId, evalRounds.id))
    .where(
      and(
        eq(evalRounds.projectId, projectId),
        eq(pairs.status, "finalized"),
        ne(pairs.roundId, roundId),
      ),
    );
  return new Set(
    rows.flatMap((row) => (row.category === null ? [] : [row.category])),
  );
}

async function knownCategoriesForRouting(
  db: DrizzleDb,
  projectId: string,
  roundId: string,
  routing: CascadeRouting,
  cache?: Map<string, Promise<ReadonlySet<string>>>,
): Promise<ReadonlySet<string>> {
  // Explicit slices do not need historical membership, and a zero new-category
  // ratio disables the only other consumer of this set.
  if (routing.new_category_ratio === 0 && routing.slice_categories.length === 0) {
    return new Set<string>();
  }
  if (!cache) return loadKnownCategories(db, projectId, roundId);

  // Cache only for this consumer batch. The round id is part of the key because
  // history deliberately excludes the current round; no cross-request stale
  // categories or cross-round membership can leak through this optimization.
  const key = `${projectId}\0${roundId}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = loadKnownCategories(db, projectId, roundId);
    cache.set(key, pending);
  }
  return pending;
}

/** Persists and replays the primary vote's durable routing decision. The
 *  stored judgment and routing row win over a redelivery's fresh LLM result.
 *  Secondary job rows precede queue messages and dedup on the existing
 *  (round, pair, config) key, so every pre-success crash can converge. */
export async function routeCascadePrimaryVote(
  db: DrizzleDb,
  queue: JobQueue<LlmMessageBody> | undefined,
  job: {
    id: string;
    pairId: string;
    roundId: string;
    llmConfigId: string;
    status: "pending" | "success" | "failed";
    attempts: number;
  },
  context: {
    judging: RoundJudging;
    projectId: string;
    category: string | null;
  },
  knownCategoriesCache?: Map<string, Promise<ReadonlySet<string>>>,
): Promise<void> {
  const voteRows = await db
    .select({ grade: judgments.grade, confidence: judgments.confidence })
    .from(judgments)
    .where(
      and(
        eq(judgments.pairId, job.pairId),
        eq(judgments.source, "llm"),
        eq(judgments.llmConfigId, job.llmConfigId),
      ),
    )
    .orderBy(asc(judgments.createdAt), asc(judgments.id))
    .limit(1);
  const storedVote = voteRows[0];
  if (!storedVote) return;

  let routingRows = await db
    .select()
    .from(llmCascadeRoutings)
    .where(eq(llmCascadeRoutings.pairId, job.pairId))
    .limit(1);
  let routingRow = routingRows[0];

  if (!routingRow) {
    const configRows = await db
      .select()
      .from(llmConfigs)
      .where(eq(llmConfigs.id, job.llmConfigId))
      .limit(1);
    const config = configRows[0];
    if (!config) throw new Error("cascade primary config missing after vote");
    const [confidenceGatePassed, knownCategories] = await Promise.all([
      getConfidenceGatePassed(db, config),
      knownCategoriesForRouting(
        db,
        context.projectId,
        job.roundId,
        context.judging.routing,
        knownCategoriesCache,
      ),
    ]);
    const decision = await decideCascadeRouting({
      pairId: job.pairId,
      roundId: job.roundId,
      confidence: storedVote.confidence,
      routing: context.judging.routing,
      confidenceGatePassed,
      category: context.category,
      knownCategories,
    });
    await db
      .insert(llmCascadeRoutings)
      .values({
        id: crypto.randomUUID(),
        pairId: job.pairId,
        roundId: job.roundId,
        decision: decision.decision,
        triggers: JSON.stringify(decision.triggers),
        primaryConfidence: storedVote.confidence,
      })
      .onConflictDoNothing();
    routingRows = await db
      .select()
      .from(llmCascadeRoutings)
      .where(eq(llmCascadeRoutings.pairId, job.pairId))
      .limit(1);
    routingRow = routingRows[0];
  }
  if (!routingRow || routingRow.decision === "finalize_single") return;

  const secondaryConfigId = context.judging.llm_config_ids[1];
  const secondaryConfigRows = secondaryConfigId
    ? await db
        .select()
        .from(llmConfigs)
        .where(eq(llmConfigs.id, secondaryConfigId))
        .limit(1)
    : [];
  const secondaryConfig = secondaryConfigRows[0];
  const existingJobs = secondaryConfigId
    ? await db
        .select()
        .from(llmJobs)
        .where(
          and(
            eq(llmJobs.roundId, job.roundId),
            eq(llmJobs.pairId, job.pairId),
            eq(llmJobs.llmConfigId, secondaryConfigId),
          ),
        )
        .limit(1)
    : [];
  let existingJob = existingJobs[0];

  const sendSecondaryMessage = async (secondaryJob: {
    id: string;
    roundId: string;
    pairId: string;
    llmConfigId: string;
  }) => {
    if (!queue) {
      throw new Error("LLM_ANNOTATE binding missing for cascade escalation");
    }
    await queue.sendBatch([
      {
        body: {
          kind: "pair" as const,
          round_id: secondaryJob.roundId,
          pair_id: secondaryJob.pairId,
          llm_config_id: secondaryJob.llmConfigId,
          job_id: secondaryJob.id,
        },
      },
    ]);
  };

  // A recorded id is a durable reference, not a hint to regenerate work.
  // Fallback deliberately deletes that job; a later primary replay must leave
  // the pair human-owned instead of resurrecting the deleted secondary job.
  if (
    routingRow.secondaryJobId !== null &&
    existingJob?.id !== routingRow.secondaryJobId
  ) {
    return;
  }

  if (existingJob) {
    // secondary_job_id is also the durable "queue send completed" marker. A
    // crash before that write replays the message, never the job insert.
    if (routingRow.secondaryJobId !== existingJob.id) {
      if (existingJob.status === "pending") {
        await sendSecondaryMessage(existingJob);
      }
      await db
        .update(llmCascadeRoutings)
        .set({ secondaryJobId: existingJob.id })
        .where(eq(llmCascadeRoutings.pairId, job.pairId));
    }
    return;
  }

  // A routing row with a NULL marker is ambiguous until ownership is checked:
  // it may be a pre-secondary-insert crash (recoverable) or fallback's deleted
  // jobs (terminal). Only the original pending generation on an LLM-owned pair
  // may create work. The INSERT below repeats these guards atomically.
  const livePrimary = await db
    .select({ id: llmJobs.id })
    .from(llmJobs)
    .innerJoin(pairs, eq(llmJobs.pairId, pairs.id))
    .where(
      and(
        eq(llmJobs.id, job.id),
        eq(llmJobs.roundId, job.roundId),
        eq(llmJobs.llmConfigId, job.llmConfigId),
        eq(llmJobs.status, "pending"),
        eq(llmJobs.attempts, job.attempts),
        eq(pairs.id, job.pairId),
        eq(pairs.humanVotesRequired, 0),
      ),
    )
    .limit(1);
  if (livePrimary.length === 0) return;

  // With no secondary work yet, retirement of the secondary config is a
  // durable single-vote downgrade.
  if (!secondaryConfig || secondaryConfig.enabled !== 1) {
    await db
      .update(llmCascadeRoutings)
      .set({
        decision: "finalize_single",
        note: "secondary_unavailable",
        secondaryJobId: null,
      })
      .where(
        and(
          eq(llmCascadeRoutings.pairId, job.pairId),
          eq(llmCascadeRoutings.decision, "escalate"),
        ),
      );
    return;
  }

  const secondaryJob = {
    id: crypto.randomUUID(),
    roundId: job.roundId,
    pairId: job.pairId,
    llmConfigId: secondaryConfig.id,
    promptVersion: secondaryConfig.promptVersion,
    model: secondaryConfig.model,
    promptTemplate: secondaryConfig.promptTemplate,
  };
  await db.run(sql`
    INSERT INTO "llm_jobs" (id, round_id, pair_id, llm_config_id, prompt_version, model, prompt_template)
    SELECT ${secondaryJob.id}, ${secondaryJob.roundId}, ${secondaryJob.pairId},
      ${secondaryJob.llmConfigId}, ${secondaryJob.promptVersion},
      ${secondaryJob.model}, ${secondaryJob.promptTemplate}
    WHERE EXISTS (
      SELECT 1 FROM "llm_jobs" AS "primary_job"
      INNER JOIN "pairs" ON "pairs"."id" = "primary_job"."pair_id"
      WHERE "primary_job"."id" = ${job.id}
        AND "primary_job"."round_id" = ${job.roundId}
        AND "primary_job"."llm_config_id" = ${job.llmConfigId}
        AND "primary_job"."status" = 'pending'
        AND "primary_job"."attempts" = ${job.attempts}
        AND "pairs"."id" = ${job.pairId}
        AND "pairs"."human_votes_required" = 0
    )
    ON CONFLICT DO NOTHING
  `);
  const convergedJobs = await db
    .select()
    .from(llmJobs)
    .where(
      and(
        eq(llmJobs.roundId, job.roundId),
        eq(llmJobs.pairId, job.pairId),
        eq(llmJobs.llmConfigId, secondaryConfig.id),
      ),
    )
    .limit(1);
  existingJob = convergedJobs[0];
  // Fallback may have won between the ownership read and conditional INSERT.
  if (!existingJob) return;
  if (existingJob.status === "pending") {
    await sendSecondaryMessage(existingJob);
  }
  await db
    .update(llmCascadeRoutings)
    .set({ secondaryJobId: existingJob.id })
    .where(eq(llmCascadeRoutings.pairId, job.pairId));
}
