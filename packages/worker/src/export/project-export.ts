import { eq, inArray } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import {
  arbitrations,
  assignments,
  auditLogs,
  evalRounds,
  fetchJobs,
  goldLabels,
  goldenResults,
  goldenTasks,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmCascadeRoutings,
  llmConfigs,
  llmJobs,
  pairs,
  productSnapshots,
  queries,
  resampleRecords,
  searchSources,
} from "@queryjudge/core/db/schema";

/**
 * Full-project export (M8, §1 anti-goal #1, §8): every row the project owns,
 * one `jsonl/<entity>.jsonl` file per entity plus a manifest, packed into a
 * tar by the route.
 *
 * Credential columns (search_sources.auth_config, llm_configs.api_key) are
 * dumped AS STORED — AES-GCM ciphertext with the "enc:v1:" prefix — and the
 * manifest flags `credentials: "encrypted"`. Plaintext never enters the
 * export; restoring into a fresh instance requires re-entering credentials.
 */

/** Pre-gzip byte ceiling for the synchronous export (v1 small-team scope;
 * async R2 export is parked in the backlog). The route answers 413
 * `export_too_large` above it. Mutable so tests can lower the ceiling
 * instead of seeding 20MB. */
export const exportLimits = { maxBytes: 20 * 1024 * 1024 };

/** IN-list chunks stay well under D1's 100-bound-variable cap. */
const ID_CHUNK_SIZE = 90;

/** Runs `query` once per ID_CHUNK_SIZE slice of `ids` and concatenates. An
 * empty id set short-circuits to [] without issuing a query. */
async function chunkedByIds<Row>(
  ids: string[],
  query: (chunk: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    rows.push(...(await query(ids.slice(i, i + ID_CHUNK_SIZE))));
  }
  return rows;
}

function snakeKey(key: string): string {
  return key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
}

/** camelCase TS row → snake_case export row; Date columns → ISO strings. */
function toExportRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[snakeKey(key)] = value instanceof Date ? value.toISOString() : value;
  }
  return out;
}

function toJsonl(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  return `${rows.map((row) => JSON.stringify(toExportRow(row))).join("\n")}\n`;
}

/** id ordering keeps every entity file deterministic (not all tables carry
 * created_at — pairs, product_snapshots, assignments — so id is the one
 * universal sort key). */
function byId(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const x = String(a.id);
  const y = String(b.id);
  return x < y ? -1 : x > y ? 1 : 0;
}

export interface ProjectExport {
  files: Array<{ name: string; content: string }>;
  /** Entity name → exported row count, mirrored into the manifest. */
  counts: Record<string, number>;
}

/**
 * Collects every entity of one project. Entities with their own project_id
 * filter on it directly; round-scoped entities (pairs, fetch_jobs, llm_jobs,
 * resample_records) go through the project's round id set, pair-scoped ones
 * (judgments, arbitrations) through the project's pair id set, and
 * calibration items through the project's run id set — each IN-list chunked
 * under the D1 bound-variable cap. Assignments have three project paths
 * (pair-bound, round-bound, golden-task-bound) and are merged by id.
 */
export async function buildProjectExport(
  db: DrizzleDb,
  projectId: string,
): Promise<ProjectExport> {
  const queryRows = await db
    .select()
    .from(queries)
    .where(eq(queries.projectId, projectId));
  const snapshotRows = await db
    .select()
    .from(productSnapshots)
    .where(eq(productSnapshots.projectId, projectId));
  const roundRows = await db
    .select()
    .from(evalRounds)
    .where(eq(evalRounds.projectId, projectId));
  const roundIds = roundRows.map((r) => r.id);

  const pairRows = await chunkedByIds(roundIds, (chunk) =>
    db.select().from(pairs).where(inArray(pairs.roundId, chunk)),
  );
  const pairIds = pairRows.map((p) => p.id);

  const judgmentRows = await chunkedByIds(pairIds, (chunk) =>
    db.select().from(judgments).where(inArray(judgments.pairId, chunk)),
  );
  const arbitrationRows = await chunkedByIds(pairIds, (chunk) =>
    db.select().from(arbitrations).where(inArray(arbitrations.pairId, chunk)),
  );

  const goldenTaskRows = await db
    .select()
    .from(goldenTasks)
    .where(eq(goldenTasks.projectId, projectId));
  const goldenTaskIds = goldenTaskRows.map((t) => t.id);
  const goldenResultRows = await chunkedByIds(goldenTaskIds, (chunk) =>
    db
      .select()
      .from(goldenResults)
      .where(inArray(goldenResults.goldenTaskId, chunk)),
  );

  const assignmentsByPair = await chunkedByIds(pairIds, (chunk) =>
    db.select().from(assignments).where(inArray(assignments.pairId, chunk)),
  );
  const assignmentsByRound = await chunkedByIds(roundIds, (chunk) =>
    db.select().from(assignments).where(inArray(assignments.roundId, chunk)),
  );
  const assignmentsByGoldenTask = await chunkedByIds(goldenTaskIds, (chunk) =>
    db
      .select()
      .from(assignments)
      .where(inArray(assignments.goldenTaskId, chunk)),
  );
  const assignmentMap = new Map<string, (typeof assignmentsByPair)[number]>();
  for (const row of [
    ...assignmentsByPair,
    ...assignmentsByRound,
    ...assignmentsByGoldenTask,
  ]) {
    assignmentMap.set(row.id, row);
  }
  const assignmentRows = [...assignmentMap.values()];

  const resampleRows = await chunkedByIds(roundIds, (chunk) =>
    db
      .select()
      .from(resampleRecords)
      .where(inArray(resampleRecords.roundId, chunk)),
  );
  const fetchJobRows = await chunkedByIds(roundIds, (chunk) =>
    db.select().from(fetchJobs).where(inArray(fetchJobs.roundId, chunk)),
  );
  const llmJobRows = await chunkedByIds(roundIds, (chunk) =>
    db.select().from(llmJobs).where(inArray(llmJobs.roundId, chunk)),
  );
  const cascadeRoutingRows = await chunkedByIds(roundIds, (chunk) =>
    db
      .select()
      .from(llmCascadeRoutings)
      .where(inArray(llmCascadeRoutings.roundId, chunk)),
  );

  const searchSourceRows = await db
    .select()
    .from(searchSources)
    .where(eq(searchSources.projectId, projectId));
  const llmConfigRows = await db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.projectId, projectId));
  const goldLabelRows = await db
    .select()
    .from(goldLabels)
    .where(eq(goldLabels.projectId, projectId));

  const calibrationRunRows = await db
    .select()
    .from(llmCalibrationRuns)
    .where(eq(llmCalibrationRuns.projectId, projectId));
  const calibrationRunIds = calibrationRunRows.map((r) => r.id);
  const calibrationItemRows = await chunkedByIds(calibrationRunIds, (chunk) =>
    db
      .select()
      .from(llmCalibrationItems)
      .where(inArray(llmCalibrationItems.runId, chunk)),
  );

  const auditRows = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.projectId, projectId));

  const entities: Array<{ name: string; rows: Array<Record<string, unknown>> }> = [
    { name: "queries", rows: queryRows },
    { name: "product_snapshots", rows: snapshotRows },
    { name: "eval_rounds", rows: roundRows },
    { name: "pairs", rows: pairRows },
    { name: "assignments", rows: assignmentRows },
    { name: "judgments", rows: judgmentRows },
    { name: "arbitrations", rows: arbitrationRows },
    { name: "golden_tasks", rows: goldenTaskRows },
    { name: "golden_results", rows: goldenResultRows },
    // All versions, active and superseded alike.
    { name: "gold_labels", rows: goldLabelRows },
    { name: "search_sources", rows: searchSourceRows },
    { name: "llm_configs", rows: llmConfigRows },
    { name: "resample_records", rows: resampleRows },
    { name: "fetch_jobs", rows: fetchJobRows },
    { name: "llm_jobs", rows: llmJobRows },
    { name: "llm_cascade_routings", rows: cascadeRoutingRows },
    { name: "llm_calibration_runs", rows: calibrationRunRows },
    { name: "llm_calibration_items", rows: calibrationItemRows },
    { name: "audit_logs", rows: auditRows },
  ];

  const counts: Record<string, number> = {};
  const files = entities.map(({ name, rows }) => {
    counts[name] = rows.length;
    return { name: `jsonl/${name}.jsonl`, content: toJsonl(rows.sort(byId)) };
  });

  const manifest = {
    format: "relevance-evaluation-export",
    version: 1,
    exported_at: new Date().toISOString(),
    project_id: projectId,
    credentials: "encrypted",
    entities: counts,
  };
  files.push({
    name: "manifest.json",
    content: `${JSON.stringify(manifest, null, 2)}\n`,
  });

  return { files, counts };
}
