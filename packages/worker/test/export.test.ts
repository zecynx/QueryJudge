/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { count, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { encryptCredential, loadCredentialKey } from "@queryjudge/core/crypto/credentials";
import { createDb, type DrizzleDb } from "../src/db/client";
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
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  resampleRecords,
  searchSources,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { exportLimits } from "@queryjudge/core/export/project-export";
import { buildTar } from "@queryjudge/core/export/tar";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      CREDENTIAL_KEY?: string;
      AI?: Ai;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";
const HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SEARCH_SECRET = "search-basic-auth-plaintext";
const LLM_SECRET = "sk-llm-plaintext-key";

let db: DrizzleDb;
let tenantId = "";
let otherTenantId = "";
let projectId = "";
let otherProjectId = "";
let pmId = "";
let pmCookie = "";
let raterId = "";
let raterCookie = "";
let otherPmCookie = "";

// Ids of the other tenant's rows — none of them may leak into the export.
let oQueryId = "";
let oPairId = "";
let cascadePairId = "";
let cascadeRoundId = "";

function get(path: string, cookie?: string): Promise<Response> {
  return SELF.fetch(`${BASE}${path}`, {
    headers: cookie === undefined ? {} : { cookie },
  });
}

// ---------------------------------------------------------------------------
// Minimal USTAR reader: walks 512-byte blocks, verifies every header checksum
// and the ustar magic, and returns the file entries. Stops at the first
// all-zero block (the two-block end marker).
// ---------------------------------------------------------------------------

interface TarEntry {
  name: string;
  content: string;
}

function parseOctalField(field: Uint8Array): number {
  const text = new TextDecoder()
    .decode(field)
    .replace(/\0.*$/s, "")
    .trim();
  return text === "" ? 0 : Number.parseInt(text, 8);
}

function untar(buf: Uint8Array): TarEntry[] {
  const decoder = new TextDecoder();
  const entries: TarEntry[] = [];
  let offset = 0;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) {
      break;
    }
    const stored = parseOctalField(header.subarray(148, 156));
    let sum = 0;
    for (let i = 0; i < 512; i++) {
      // The checksum field itself counts as eight spaces.
      sum += i >= 148 && i < 156 ? 0x20 : header[i];
    }
    expect(sum, `checksum for entry at block ${offset / 512}`).toBe(stored);
    expect(decoder.decode(header.subarray(257, 262))).toBe("ustar");
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/s, "");
    const size = parseOctalField(header.subarray(124, 136));
    entries.push({
      name,
      content: decoder.decode(
        buf.subarray(offset + 512, offset + 512 + size),
      ),
    });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Fetches the export and returns the decoded tar entries by file name. */
async function exportEntries(): Promise<{
  byName: Map<string, string>;
  tarText: string;
  entryCount: number;
}> {
  const res = await get(`/api/projects/${projectId}/export`, pmCookie);
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("application/gzip");
  expect(res.headers.get("Content-Disposition")).toContain("attachment");
  const tarBytes = await gunzip(new Uint8Array(await res.arrayBuffer()));
  const entries = untar(tarBytes);
  return {
    byName: new Map(entries.map((e) => [e.name, e.content])),
    tarText: new TextDecoder().decode(tarBytes),
    entryCount: entries.length,
  };
}

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: forTenant,
    email,
    name: email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId: forTenant,
    role,
  });
  const token = await createSession(env.SESSIONS, {
    userId,
    tenantId: forTenant,
  });
  return { userId, cookie: `re_session=${token}` };
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  env.CREDENTIAL_KEY = HEX_KEY;
  const credentialKey = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;

  tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Export Tenant" });
  otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });

  projectId = crypto.randomUUID();
  await db
    .insert(projects)
    .values({ id: projectId, tenantId, name: "Export Project" });
  otherProjectId = crypto.randomUUID();
  await db
    .insert(projects)
    .values({ id: otherProjectId, tenantId: otherTenantId, name: "Other" });

  ({ userId: pmId, cookie: pmCookie } = await makeUser(
    "pm@export.test",
    "project_manager",
    tenantId,
  ));
  ({ userId: raterId, cookie: raterCookie } = await makeUser(
    "rater@export.test",
    "rater",
    tenantId,
  ));
  ({ cookie: otherPmCookie } = await makeUser(
    "pm@other-export.test",
    "project_manager",
    otherTenantId,
  ));

  // --- Project data: at least one row in every exported entity. -------------

  const queryId1 = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId1,
    projectId,
    text: "浓缩 咖啡",
    hash: "hash-q1",
  });
  const queryId2 = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId2,
    projectId,
    text: "=1+1",
    hash: "hash-q2",
  });

  const searchSourceId = crypto.randomUUID();
  await db.insert(searchSources).values({
    id: searchSourceId,
    projectId,
    name: "main-source",
    type: "generic",
    endpoint: "https://search.example.com",
    authConfig: await encryptCredential(credentialKey, SEARCH_SECRET),
    requestTpl: "{}",
    responseMap: "{}",
  });

  const llmConfigId = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id: llmConfigId,
    projectId,
    name: "judge-1",
    provider: "openai_compatible",
    endpoint: "https://llm.example.com",
    model: "gpt-test",
    apiKey: await encryptCredential(credentialKey, LLM_SECRET),
    promptTemplate: "grade it",
  });

  const roundId1 = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId1,
    projectId,
    name: "round-1",
    status: "rating",
    config: JSON.stringify({
      judging: { mode: "llm_cascade", llm_config_ids: [llmConfigId, "secondary"] },
    }),
  });
  const roundId2 = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: roundId2,
    projectId,
    name: "round-2",
    status: "done",
  });

  const snapshotId1 = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId1,
    projectId,
    productId: "p1",
    title: "Product One",
    fingerprint: "fp-1",
    roundId: roundId1,
  });
  const snapshotId2 = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId2,
    projectId,
    productId: "p2",
    title: "Product Two",
    fingerprint: "fp-2",
    roundId: roundId1,
  });

  const pairId1 = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId1,
    roundId: roundId1,
    queryId: queryId1,
    productId: "p1",
    snapshotId: snapshotId1,
    rank: 1,
  });
  cascadePairId = pairId1;
  cascadeRoundId = roundId1;
  const pairId2 = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId2,
    roundId: roundId1,
    queryId: queryId2,
    productId: "p2",
    snapshotId: snapshotId2,
    rank: 2,
  });

  const goldenTaskId = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id: goldenTaskId,
    projectId,
    queryId: queryId1,
    productId: "g1",
    grade: 3,
    rationale: "known good",
  });

  // Assignments cover all three project paths: pair-bound, golden-task-bound,
  // and round-bound (which is BOTH round- and golden-task-bound, exercising
  // the export's id-dedupe).
  const assignmentId1 = crypto.randomUUID();
  await db.insert(assignments).values({
    id: assignmentId1,
    pairId: pairId1,
    userId: raterId,
    seq: 1,
    status: "submitted",
  });
  const assignmentId2 = crypto.randomUUID();
  await db.insert(assignments).values({
    id: assignmentId2,
    pairId: null,
    userId: raterId,
    kind: "golden",
    seq: 1,
    goldenTaskId,
  });
  const assignmentId3 = crypto.randomUUID();
  await db.insert(assignments).values({
    id: assignmentId3,
    pairId: null,
    userId: raterId,
    kind: "golden",
    seq: 2,
    goldenTaskId,
    roundId: roundId1,
  });

  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId: pairId1,
    assignmentId: assignmentId1,
    source: "human",
    grade: 3,
    judgeId: raterId,
  });
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId: pairId1,
    source: "llm",
    grade: 1,
    llmConfigId,
  });

  await db.insert(arbitrations).values({
    id: crypto.randomUUID(),
    pairId: pairId1,
    arbitratorId: raterId,
    grade: 2,
    reason: "middle ground",
    overruledAssignmentIds: JSON.stringify([assignmentId1]),
  });

  await db.insert(goldenResults).values({
    id: crypto.randomUUID(),
    goldenTaskId,
    userId: raterId,
    assignmentId: assignmentId2,
    grade: 3,
    correct: 1,
    context: "exam",
  });

  // Gold labels: three active + one superseded (export keeps all versions;
  // labels.csv keeps only the active one). Fixed timestamps make the CSV
  // assertion exact.
  const labelTime = new Date(1_700_000_000_000);
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId,
    queryId: queryId1,
    productId: "p1",
    grade: 3,
    source: "human",
    version: 2,
    active: 1,
    createdAt: labelTime,
    updatedAt: labelTime,
  });
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId,
    queryId: queryId1,
    productId: "p1",
    grade: 2,
    source: "human",
    version: 1,
    active: 0,
    createdAt: labelTime,
    updatedAt: labelTime,
  });
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId,
    queryId: queryId2,
    productId: "p2",
    grade: 1,
    source: "llm",
    version: 1,
    active: 1,
    createdAt: labelTime,
    updatedAt: labelTime,
  });
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId,
    queryId: queryId1,
    productId: "p,3",
    grade: 4,
    source: "arbitration",
    version: 1,
    active: 1,
    createdAt: labelTime,
    updatedAt: labelTime,
  });

  await db.insert(resampleRecords).values({
    id: crypto.randomUUID(),
    roundId: roundId1,
    pairId: pairId1,
    originalGrade: 3,
    regrade: 3,
    overturned: 0,
  });
  await db.insert(fetchJobs).values({
    id: crypto.randomUUID(),
    roundId: roundId1,
    queryId: queryId1,
    status: "success",
  });
  await db.insert(llmJobs).values({
    id: crypto.randomUUID(),
    roundId: roundId1,
    pairId: pairId1,
    llmConfigId,
    status: "success",
    promptVersion: 1,
    model: "gpt-test",
    promptTemplate: "grade it",
  });

  await db.insert(llmCascadeRoutings).values({
    id: crypto.randomUUID(),
    pairId: pairId1,
    roundId: roundId1,
    decision: "finalize_single",
    triggers: "[]",
    primaryConfidence: 0.87,
    secondaryJobId: null,
    note: null,
  });

  const calibrationRunId = crypto.randomUUID();
  await db.insert(llmCalibrationRuns).values({
    id: calibrationRunId,
    projectId,
    llmConfigId,
    status: "done",
    promptVersion: 1,
    model: "gpt-test",
    promptTemplate: "grade it",
  });
  await db.insert(llmCalibrationItems).values({
    id: crypto.randomUUID(),
    runId: calibrationRunId,
    goldenTaskId,
    status: "done",
    expectedGrade: 3,
    llmGrade: 3,
    correct: 1,
  });

  await db.insert(auditLogs).values({
    id: crypto.randomUUID(),
    tenantId,
    projectId,
    userId: pmId,
    action: "seed.row",
    entity: "project",
    entityId: projectId,
    detail: JSON.stringify({ seed: true }),
  });

  // --- Other tenant: rows that must NOT leak into this project's export. ----

  oQueryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: oQueryId,
    projectId: otherProjectId,
    text: "other-query",
    hash: "hash-other",
  });
  const oSearchSourceId = crypto.randomUUID();
  await db.insert(searchSources).values({
    id: oSearchSourceId,
    projectId: otherProjectId,
    name: "other-source",
    type: "generic",
    endpoint: "https://other.example.com",
    authConfig: await encryptCredential(credentialKey, "other-secret"),
    requestTpl: "{}",
    responseMap: "{}",
  });
  const oLlmConfigId = crypto.randomUUID();
  await db.insert(llmConfigs).values({
    id: oLlmConfigId,
    projectId: otherProjectId,
    name: "other-judge",
    provider: "workers_ai",
    model: "@cf/meta/llama-3.1-8b-instruct",
    promptTemplate: "grade it",
  });
  const oRoundId = crypto.randomUUID();
  await db.insert(evalRounds).values({
    id: oRoundId,
    projectId: otherProjectId,
    name: "other-round",
  });
  const oSnapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: oSnapshotId,
    projectId: otherProjectId,
    productId: "o1",
    title: "Other Product",
    fingerprint: "fp-other",
    roundId: oRoundId,
  });
  oPairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: oPairId,
    roundId: oRoundId,
    queryId: oQueryId,
    productId: "o1",
    snapshotId: oSnapshotId,
    rank: 1,
  });
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId: oPairId,
    source: "human",
    grade: 2,
    judgeId: raterId,
  });
  await db.insert(llmCascadeRoutings).values({
    id: crypto.randomUUID(),
    pairId: oPairId,
    roundId: oRoundId,
    decision: "finalize_single",
    triggers: "[]",
    primaryConfidence: 0.42,
  });
  const oGoldenTaskId = crypto.randomUUID();
  await db.insert(goldenTasks).values({
    id: oGoldenTaskId,
    projectId: otherProjectId,
    queryId: oQueryId,
    productId: "og1",
    grade: 1,
    rationale: "other",
  });
  await db.insert(assignments).values({
    id: crypto.randomUUID(),
    pairId: null,
    userId: raterId,
    kind: "golden",
    seq: 1,
    goldenTaskId: oGoldenTaskId,
  });
  await db.insert(goldLabels).values({
    id: crypto.randomUUID(),
    projectId: otherProjectId,
    queryId: oQueryId,
    productId: "o1",
    grade: 2,
    source: "human",
    version: 1,
    active: 1,
  });
});

describe("buildTar", () => {
  it("round-trips files with valid checksums and a two-block end marker", () => {
    const tar = buildTar([
      { name: "a.txt", content: "hello" },
      { name: "jsonl/queries.jsonl", content: '{"id":"1"}\n{"id":"2"}\n' },
      { name: "empty.jsonl", content: "" },
    ]);
    expect(tar.length % 512).toBe(0);
    // Ends with two 512-byte zero blocks.
    expect(tar.subarray(tar.length - 1024).every((b) => b === 0)).toBe(true);
    // untar asserts every header checksum and the ustar magic.
    const entries = untar(tar);
    expect(entries.map((e) => e.name)).toEqual([
      "a.txt",
      "jsonl/queries.jsonl",
      "empty.jsonl",
    ]);
    expect(entries[0].content).toBe("hello");
    expect(entries[1].content).toBe('{"id":"1"}\n{"id":"2"}\n');
    expect(entries[2].content).toBe("");
  });

  it("sizes entries in bytes, not characters (multibyte utf-8)", () => {
    const content = "浓缩 咖啡\n";
    const entries = untar(buildTar([{ name: "u.txt", content }]));
    expect(entries).toHaveLength(1);
    expect(entries[0].content).toBe(content);
  });
});

describe("GET /api/projects/:id/export", () => {
  it("exports every entity as parseable JSONL with database-matching counts", async () => {
    // Counted BEFORE the request: the export's own audit row is written after
    // the archive is built, so it must not appear inside it.
    const auditBefore = (
      await db
        .select({ n: count() })
        .from(auditLogs)
        .where(eq(auditLogs.projectId, projectId))
    )[0].n;

    const { byName, tarText, entryCount } = await exportEntries();

    // 19 entity files + manifest.json.
    expect(entryCount).toBe(20);
    expect([...byName.keys()].sort()).toEqual(
      [
        "jsonl/queries.jsonl",
        "jsonl/product_snapshots.jsonl",
        "jsonl/eval_rounds.jsonl",
        "jsonl/pairs.jsonl",
        "jsonl/assignments.jsonl",
        "jsonl/judgments.jsonl",
        "jsonl/arbitrations.jsonl",
        "jsonl/golden_tasks.jsonl",
        "jsonl/golden_results.jsonl",
        "jsonl/gold_labels.jsonl",
        "jsonl/search_sources.jsonl",
        "jsonl/llm_configs.jsonl",
        "jsonl/resample_records.jsonl",
        "jsonl/fetch_jobs.jsonl",
        "jsonl/llm_jobs.jsonl",
        "jsonl/llm_cascade_routings.jsonl",
        "jsonl/llm_calibration_runs.jsonl",
        "jsonl/llm_calibration_items.jsonl",
        "jsonl/audit_logs.jsonl",
        "manifest.json",
      ].sort(),
    );

    const expected: Record<string, number> = {
      queries: 2,
      product_snapshots: 2,
      eval_rounds: 2,
      pairs: 2,
      assignments: 3,
      judgments: 2,
      arbitrations: 1,
      golden_tasks: 1,
      golden_results: 1,
      gold_labels: 4,
      search_sources: 1,
      llm_configs: 1,
      resample_records: 1,
      fetch_jobs: 1,
      llm_jobs: 1,
      llm_cascade_routings: 1,
      llm_calibration_runs: 1,
      llm_calibration_items: 1,
      audit_logs: auditBefore,
    };

    const manifest = JSON.parse(byName.get("manifest.json")!) as {
      version: number;
      project_id: string;
      credentials: string;
      exported_at: string;
      entities: Record<string, number>;
    };
    expect(manifest.version).toBe(1);
    expect(manifest.project_id).toBe(projectId);
    expect(manifest.credentials).toBe("encrypted");
    expect(Number.isNaN(Date.parse(manifest.exported_at))).toBe(false);

    for (const [entity, n] of Object.entries(expected)) {
      expect(manifest.entities[entity], `manifest count: ${entity}`).toBe(n);
      const jsonl = byName.get(`jsonl/${entity}.jsonl`);
      expect(jsonl, `file: ${entity}`).toBeDefined();
      const text = jsonl ?? "";
      const lines = text === "" ? [] : text.trimEnd().split("\n");
      expect(lines.length, `line count: ${entity}`).toBe(n);
      for (const line of lines) {
        expect(() => JSON.parse(line), `parseable line in ${entity}`).not.toThrow();
      }
    }

    const routing = JSON.parse(
      byName.get("jsonl/llm_cascade_routings.jsonl")!.trim(),
    ) as Record<string, unknown>;
    expect(routing).toMatchObject({
      pair_id: cascadePairId,
      round_id: cascadeRoundId,
      decision: "finalize_single",
      triggers: "[]",
      primary_confidence: 0.87,
      secondary_job_id: null,
      note: null,
    });

    // The other tenant's rows never leak, in any entity family.
    expect(tarText).not.toContain(otherProjectId);
    expect(tarText).not.toContain(otherTenantId);
    expect(tarText).not.toContain(oQueryId);
    expect(tarText).not.toContain(oPairId);
  });

  it("writes an export.project audit row with the entity counts", async () => {
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "export.project"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      userId: pmId,
      entity: "project",
      entityId: projectId,
    });
    const detail = JSON.parse(rows[0].detail!) as {
      entities: Record<string, number>;
    };
    expect(detail.entities.queries).toBe(2);
    expect(detail.entities.gold_labels).toBe(4);
    expect(detail.entities.search_sources).toBe(1);
  });

  it("exports credential columns as enc:v1 ciphertext, never plaintext", async () => {
    const { byName, tarText } = await exportEntries();
    expect(tarText).not.toContain(SEARCH_SECRET);
    expect(tarText).not.toContain(LLM_SECRET);

    const sourceLines = byName.get("jsonl/search_sources.jsonl")!.trim();
    const source = JSON.parse(sourceLines) as { auth_config: string };
    expect(source.auth_config).toMatch(/^enc:v1:/);

    const configLines = byName.get("jsonl/llm_configs.jsonl")!.trim();
    const config = JSON.parse(configLines) as { api_key: string };
    expect(config.api_key).toMatch(/^enc:v1:/);
  });

  it("returns 413 export_too_large when the archive exceeds the limit", async () => {
    const original = exportLimits.maxBytes;
    exportLimits.maxBytes = 64;
    try {
      const res = await get(`/api/projects/${projectId}/export`, pmCookie);
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: "export_too_large" });
    } finally {
      exportLimits.maxBytes = original;
    }
    // A refused export writes no audit row: still exactly the two successful
    // exports above.
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "export.project"));
    expect(rows).toHaveLength(2);
  });

  it("returns 403 for a rater and 404 for a cross-tenant project", async () => {
    expect((await get(`/api/projects/${projectId}/export`, raterCookie)).status).toBe(403);
    expect((await get(`/api/projects/${projectId}/export`, otherPmCookie)).status).toBe(404);
    expect(
      (await get(`/api/projects/${crypto.randomUUID()}/export`, pmCookie)).status,
    ).toBe(404);
  });

  it("returns 401 without a session", async () => {
    expect((await get(`/api/projects/${projectId}/export`)).status).toBe(401);
  });
});

describe("GET /api/projects/:id/labels.csv", () => {
  it("exports active gold labels with BOM, escaping and the formula guard", async () => {
    // 登录即可: a plain rater of the tenant may download the labels.
    const res = await get(`/api/projects/${projectId}/labels.csv`, raterCookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
    expect(res.headers.get("Content-Disposition")).toContain("labels.csv");

    const text = await res.text();
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trimEnd().split("\n");
    expect(lines[0]).toBe("query_text,product_id,grade,source,version,updated_at");
    // Header + 3 active labels; the superseded v1 row is excluded.
    expect(lines).toHaveLength(4);
    // Ordered by query_text then product_id; "=1+1" gets the formula-injection
    // apostrophe and the comma-carrying product id gets quoted.
    expect(lines[1]).toBe("'=1+1,p2,1,llm,1,2023-11-14T22:13:20.000Z");
    expect(lines[2]).toBe('浓缩 咖啡,"p,3",4,arbitration,1,2023-11-14T22:13:20.000Z');
    expect(lines[3]).toBe("浓缩 咖啡,p1,3,human,2,2023-11-14T22:13:20.000Z");
  });

  it("writes an export.labels audit row with the row count", async () => {
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "export.labels"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      projectId,
      userId: raterId,
      entity: "project",
      entityId: projectId,
    });
    expect(JSON.parse(rows[0].detail!)).toEqual({ rows: 3 });
  });

  it("returns 404 for a cross-tenant project and 401 without a session", async () => {
    expect(
      (await get(`/api/projects/${projectId}/labels.csv`, otherPmCookie)).status,
    ).toBe(404);
    expect((await get(`/api/projects/${projectId}/labels.csv`)).status).toBe(401);
  });
});
