// LLM judge config management (M7 Task 2): per-project CRUD for LLM configs
// plus a live test endpoint that runs one real annotation through the
// Task 1 provider abstraction.
//
// Credential handling mirrors search-sources (M6, see also
// src/crypto/credentials.ts):
// - api_key arrives in plaintext and is AES-256-GCM encrypted before it
//   touches D1 (fail-closed 503 encryption_not_configured without
//   CREDENTIAL_KEY).
// - Every response masks api_key as "••••" ("" when none is stored) — the
//   plaintext never leaves the worker.
// - PATCH with api_key omitted/empty keeps the stored ciphertext; a provided
//   value is re-encrypted.
//
// prompt_version is automatic history: a PATCH that changes prompt_template
// bumps it; any other patch leaves it alone.

import { zValidator } from "../validation";
import { and, asc, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  CredentialError,
  decryptCredential,
  encryptCredential,
  loadCredentialKey,
} from "../crypto/credentials";
import { auditLog } from "../audit/log";
import type { Database } from "../db/client";
import {
  evalRounds,
  goldenTasks,
  judgments,
  llmCalibrationItems,
  llmCalibrationRuns,
  llmConfigs,
  llmJobs,
  projects,
} from "@queryjudge/core/db/schema";
import { parseLevels } from "../judging/grading";
import {
  annotateWithOpenAI,
  annotateWithWorkersAI,
  LlmError,
} from "../llm/provider";
import {
  buildAnnotateVars,
  DEFAULT_PROMPT_TEMPLATE,
  renderPrompt,
} from "../llm/prompt";
import { requireAuth, requireRole } from "../middleware/auth";
import { demoGuard } from "../middleware/demo-guard";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor, services } from "../runtime/context";
import type { CoreConfig } from "../runtime/services";

type Db = Database;
type LlmConfig = typeof llmConfigs.$inferSelect;
type OwningProject = { id: string; gradingConfig: string };

// ---------------------------------------------------------------------------
// fetch injection
// ---------------------------------------------------------------------------

// The test endpoint calls the provider through this module-level indirection
// so tests can stub the network (same seam style as search-sources.ts).
// Production keeps the global fetch.
let fetchImpl: typeof fetch = fetch;

/** Test-only seam: replaces the fetch used by the test endpoint.
 *  Pass null to restore the global fetch. */
export function setLlmFetchImpl(impl: typeof fetch | null): void {
  fetchImpl = impl ?? fetch;
}

// ---------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Confirms the project belongs to the caller's tenant; cross-tenant ids
 * are indistinguishable from missing rows (404), matching queries.ts.
 * Returns the row (grading_config feeds the test endpoint's prompt). */
async function findOwningProject(
  db: Db,
  id: string,
  tenantId: string,
): Promise<OwningProject | null> {
  const rows = await db
    .select({ id: projects.id, gradingConfig: projects.gradingConfig })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows[0] ?? null;
}

async function findConfig(
  db: Db,
  cid: string,
  projectId: string,
): Promise<LlmConfig | null> {
  const rows = await db
    .select()
    .from(llmConfigs)
    .where(and(eq(llmConfigs.id, cid), eq(llmConfigs.projectId, projectId)))
    .limit(1);
  return rows[0] ?? null;
}

/** Serializes a row for API responses. api_key is ALWAYS masked — the
 * plaintext (or even the ciphertext) never leaves the worker. */
function serialize(row: LlmConfig) {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    endpoint: row.endpoint,
    model: row.model,
    api_key: row.apiKey === null ? "" : "••••",
    enabled: row.enabled === 1,
    prompt_template: row.promptTemplate,
    prompt_version: row.promptVersion,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

/** Loads the credential key; a missing OR malformed key both fail closed
 * (null → caller returns 503 encryption_not_configured). */
async function credentialKey(config: CoreConfig): Promise<CryptoKey | null> {
  try {
    return await loadCredentialKey({ CREDENTIAL_KEY: config.credentialKey });
  } catch (error) {
    console.error("credential key rejected:", error);
    return null;
  }
}

/** True when a non-done round's config JSON names this config in
 * judging.llm_config_ids. Round configs are JSON text and the per-project
 * round count is small, so rows are parsed one by one (no SQL LIKE). */
function roundReferencesConfig(raw: string, cid: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return false;
    const judging = (parsed as { judging?: unknown }).judging;
    if (judging === null || typeof judging !== "object") return false;
    const ids = (judging as { llm_config_ids?: unknown }).llm_config_ids;
    return Array.isArray(ids) && ids.includes(cid);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// validation
// ---------------------------------------------------------------------------

const providerSchema = z.enum(["openai_compatible", "workers_ai"]);

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    provider: providerSchema,
    endpoint: z.string().trim().min(1).max(2000).optional(),
    model: z.string().trim().min(1).max(200),
    api_key: z.string().max(2000).optional(),
    enabled: z.boolean().optional(),
    prompt_template: z.string().min(1).max(10000).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.provider !== "openai_compatible" || data.endpoint !== undefined,
    {
      path: ["endpoint"],
      message: "endpoint is required for openai_compatible",
    },
  );

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    provider: providerSchema.optional(),
    endpoint: z.string().trim().min(1).max(2000).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    api_key: z.string().max(2000).optional(),
    enabled: z.boolean().optional(),
    prompt_template: z.string().min(1).max(10000).optional(),
  })
  .strict();

const testSchema = z
  .object({
    query_text: z.string().trim().min(1).max(1000),
    product: z
      .object({
        title: z.string().trim().min(1).max(500),
        category: z.string().max(500).optional(),
        price: z.string().max(100).optional(),
        attrs: z.unknown().optional(),
      })
      .strict(),
  })
  .strict();

// llm_calibration_items inserts emit 8 bound columns per row (4 provided +
// status, attempts, created_at, updated_at defaults inlined by drizzle;
// llm_grade/correct/reason/error stay NULL): 10 rows × 8 = 80 variables,
// under D1's 100 cap (same arithmetic as llm/enqueue.ts).
const CALIBRATION_INSERT_CHUNK_SIZE = 10;
// Queue sendBatch accepts at most 100 messages per call.
const CALIBRATION_SEND_CHUNK_SIZE = 100;

// ---------------------------------------------------------------------------
// routes (mounted at /api/projects/:id/llm-configs)
// ---------------------------------------------------------------------------

/** GET / — list the project's configs (api_key masked). Readable by any
 * authenticated role; writes are PM/admin only. */
app.get("/", async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }

  const rows = await db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.projectId, projectId))
    .orderBy(asc(llmConfigs.createdAt), asc(llmConfigs.id));
  return c.json({ configs: rows.map(serialize) });
});

/** POST / — create a config. api_key arrives in plaintext and is encrypted
 *  before storage; the response is masked. prompt_version starts at 1 with
 *  the default template when none is provided. */
app.post(
  "/",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  zValidator("json", createSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = c.req.valid("json");
    let apiKey: string | null = null;
    if (body.api_key !== undefined && body.api_key !== "") {
      const key = await credentialKey(services(c).config);
      if (!key) {
        return c.json({ error: "encryption_not_configured" }, 503);
      }
      apiKey = await encryptCredential(key, body.api_key);
    }

    const now = new Date();
    const row: LlmConfig = {
      id: crypto.randomUUID(),
      projectId,
      name: body.name,
      provider: body.provider,
      // workers_ai runs against the AI binding and stores no endpoint.
      endpoint:
        body.provider === "openai_compatible" ? (body.endpoint ?? null) : null,
      model: body.model,
      apiKey,
      enabled: body.enabled === false ? 0 : 1,
      promptTemplate: body.prompt_template ?? DEFAULT_PROMPT_TEMPLATE,
      promptVersion: 1,
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(llmConfigs).values(row);
    // Audit metadata only — never the api_key.
    await auditLog(db, {
      tenantId,
      projectId,
      userId: c.get("session").userId,
      action: "llm_config.create",
      entity: "llm_config",
      entityId: row.id,
      detail: { name: row.name, provider: row.provider, model: row.model },
    });
    return c.json(serialize(row), 201);
  },
);

/** PATCH /:cid — partial update. api_key omitted/empty keeps the stored
 *  ciphertext; a provided value is re-encrypted. A prompt_template change
 *  bumps prompt_version; anything else leaves it alone. */
app.patch(
  "/:cid",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  zValidator("json", patchSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const cid = c.req.param("cid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }
    const row = await findConfig(db, cid, projectId);
    if (!row) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = c.req.valid("json");
    if (Object.keys(body).length === 0) {
      return c.json({ error: "invalid_request" }, 400);
    }

    // The provider/endpoint pair is validated on the MERGED config: an
    // openai_compatible config must end up with an endpoint, and workers_ai
    // stores none.
    const mergedProvider = body.provider ?? row.provider;
    const mergedEndpoint =
      mergedProvider === "workers_ai"
        ? null
        : (body.endpoint ?? row.endpoint);
    if (mergedProvider === "openai_compatible" && mergedEndpoint === null) {
      return c.json({ error: "invalid_params" }, 400);
    }

    const patch: Partial<LlmConfig> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.provider !== undefined) patch.provider = body.provider;
    if (body.provider !== undefined || body.endpoint !== undefined) {
      patch.endpoint = mergedEndpoint;
    }
    if (body.model !== undefined) patch.model = body.model;
    if (body.enabled !== undefined) patch.enabled = body.enabled ? 1 : 0;
    if (
      body.prompt_template !== undefined &&
      body.prompt_template !== row.promptTemplate
    ) {
      patch.promptTemplate = body.prompt_template;
      patch.promptVersion = row.promptVersion + 1;
    }
    if (body.api_key !== undefined && body.api_key !== "") {
      const key = await credentialKey(services(c).config);
      if (!key) {
        return c.json({ error: "encryption_not_configured" }, 503);
      }
      patch.apiKey = await encryptCredential(key, body.api_key);
    }

    await db.update(llmConfigs).set(patch).where(eq(llmConfigs.id, cid));
    const updated = await findConfig(db, cid, projectId);
    // Audit metadata only — field NAMES may include api_key, values never.
    await auditLog(db, {
      tenantId,
      projectId,
      userId: c.get("session").userId,
      action: "llm_config.update",
      entity: "llm_config",
      entityId: cid,
      detail: {
        name: updated!.name,
        provider: updated!.provider,
        fields: Object.keys(body),
      },
    });
    return c.json(serialize(updated!));
  },
);

/** DELETE /:cid — 409 config_in_use while any judgment or llm_job references
 *  the config (FK) or a non-done round names it in judging.llm_config_ids.
 *  Disable (enabled=false) is the way to retire an in-use config. */
app.delete("/:cid", requireRole("tenant_admin", "project_manager"), demoGuard, async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const cid = c.req.param("cid") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }
  const existing = await findConfig(db, cid, projectId);
  if (!existing) {
    return c.json({ error: "not_found" }, 404);
  }

  const judgmentRefs = await db
    .select({ id: judgments.id })
    .from(judgments)
    .where(eq(judgments.llmConfigId, cid))
    .limit(1);
  if (judgmentRefs.length > 0) {
    return c.json({ error: "config_in_use" }, 409);
  }

  // llm_jobs rows pin the config too (M7): a done round keeps its job
  // history even after it stops counting as a round reference.
  const jobRefs = await db
    .select({ id: llmJobs.id })
    .from(llmJobs)
    .where(eq(llmJobs.llmConfigId, cid))
    .limit(1);
  if (jobRefs.length > 0) {
    return c.json({ error: "config_in_use" }, 409);
  }

  // Calibration runs pin the config as well (M7 Task 8): run history feeds
  // the model comparison, so a referenced config can only be disabled.
  const calibrationRefs = await db
    .select({ id: llmCalibrationRuns.id })
    .from(llmCalibrationRuns)
    .where(eq(llmCalibrationRuns.llmConfigId, cid))
    .limit(1);
  if (calibrationRefs.length > 0) {
    return c.json({ error: "config_in_use" }, 409);
  }

  const rounds = await db
    .select({ id: evalRounds.id, config: evalRounds.config })
    .from(evalRounds)
    .where(and(eq(evalRounds.projectId, projectId), ne(evalRounds.status, "done")));
  for (const round of rounds) {
    if (roundReferencesConfig(round.config, cid)) {
      return c.json({ error: "config_in_use" }, 409);
    }
  }

  await db.delete(llmConfigs).where(eq(llmConfigs.id, cid));
  await auditLog(db, {
    tenantId,
    projectId,
    userId: c.get("session").userId,
    action: "llm_config.delete",
    entity: "llm_config",
    entityId: cid,
    detail: { name: existing.name, provider: existing.provider },
  });
  return c.body(null, 204);
});

/** POST /:cid/calibrations — starts a golden calibration run for the config
 *  (M7 Task 8, §6.3 model selection): one run row snapshotting the config's
 *  model + prompt_template + prompt_version, one pending item per ACTIVE golden task
 *  (expected_grade snapshot), then one { kind: 'golden' } queue message per
 *  item (rows before messages, the same ordering enqueueLlmJobs uses).
 *  404 unknown/cross-tenant config, 409 llm_disabled for a retired config,
 *  409 calibration_running while another run of THIS config is still running
 *  (the running-check is per config — different configs may calibrate in
 *  parallel), 400 no_golden_tasks when the project has no active golden
 *  tasks, and 503 queue_not_configured when the LLM_ANNOTATE binding is
 *  missing — checked before any row is written so a missing queue never
 *  strands a running run. */
app.post(
  "/:cid/calibrations",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const cid = c.req.param("cid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }
    const config = await findConfig(db, cid, projectId);
    if (!config) {
      return c.json({ error: "not_found" }, 404);
    }
    if (config.enabled !== 1) {
      return c.json({ error: "llm_disabled" }, 409);
    }

    const running = await db
      .select({ id: llmCalibrationRuns.id })
      .from(llmCalibrationRuns)
      .where(
        and(
          eq(llmCalibrationRuns.llmConfigId, cid),
          eq(llmCalibrationRuns.status, "running"),
        ),
      )
      .limit(1);
    if (running.length > 0) {
      return c.json({ error: "calibration_running" }, 409);
    }

    const tasks = await db
      .select()
      .from(goldenTasks)
      .where(and(eq(goldenTasks.projectId, projectId), eq(goldenTasks.active, 1)))
      .orderBy(asc(goldenTasks.createdAt), asc(goldenTasks.id));
    if (tasks.length === 0) {
      return c.json({ error: "no_golden_tasks" }, 400);
    }

    const queue = services(c).queues.llmAnnotate;
    if (!queue) {
      return c.json({ error: "queue_not_configured" }, 503);
    }

    const now = new Date();
    const runId = crypto.randomUUID();
    await db.insert(llmCalibrationRuns).values({
      id: runId,
      projectId,
      llmConfigId: cid,
      status: "running",
      promptVersion: config.promptVersion,
      model: config.model,
      promptTemplate: config.promptTemplate,
      createdAt: now,
      updatedAt: now,
    });
    for (let i = 0; i < tasks.length; i += CALIBRATION_INSERT_CHUNK_SIZE) {
      await db.insert(llmCalibrationItems).values(
        tasks.slice(i, i + CALIBRATION_INSERT_CHUNK_SIZE).map((task) => ({
          id: crypto.randomUUID(),
          runId,
          goldenTaskId: task.id,
          expectedGrade: task.grade,
        })),
      );
    }
    const messages = tasks.map((task) => ({
      body: {
        kind: "golden" as const,
        run_id: runId,
        golden_task_id: task.id,
      },
    }));
    for (let i = 0; i < messages.length; i += CALIBRATION_SEND_CHUNK_SIZE) {
      await queue.sendBatch(messages.slice(i, i + CALIBRATION_SEND_CHUNK_SIZE));
    }
    return c.json({ run_id: runId, total: tasks.length }, 201);
  },
);

/** POST /:cid/test — body `{ query_text, product: { title, category?,
 *  price?, attrs? } }`. Renders the config's prompt template with the
 *  project's grading levels and runs ONE live annotation (nothing is
 *  persisted); openai_compatible configs decrypt the stored api key in
 *  memory first. Both outcomes return HTTP 200: `{ ok: true, grade, reason }`
 *  or `{ ok: false, error: { code, message } }`. LlmError messages are
 *  already credential-sanitized — pass them through. */
app.post(
  "/:cid/test",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  zValidator("json", testSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const cid = c.req.param("cid") ?? "";
    const tenantId = c.get("tenantId");

    const project = await findOwningProject(db, projectId, tenantId);
    if (!project) {
      return c.json({ error: "not_found" }, 404);
    }
    const row = await findConfig(db, cid, projectId);
    if (!row) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = c.req.valid("json");
    const levels = parseLevels(project.gradingConfig);
    const prompt = renderPrompt(
      row.promptTemplate,
      buildAnnotateVars({
        query: body.query_text,
        product: {
          title: body.product.title,
          category: body.product.category ?? null,
          price: body.product.price ?? null,
          attrs: body.product.attrs,
        },
        levels,
      }),
    );

    try {
      let result: { grade: number; reason: string };
      if (row.provider === "workers_ai") {
        // The AI binding needs no api key; a stored one (e.g. left over from
        // a provider switch) is ignored rather than decrypted.
        result = await annotateWithWorkersAI(
          services(c).workersAi,
          row.model,
          prompt,
          levels - 1,
        );
      } else {
        // Unreachable through the API (create/patch enforce endpoint), but
        // a hand-edited row must fail as a business error, not a crash.
        if (row.endpoint === null) {
          return c.json(
            {
              ok: false,
              error: {
                code: "not_configured",
                message: "Endpoint is not configured",
              },
            },
            200,
          );
        }
        let apiKey: string | null = null;
        if (row.apiKey !== null) {
          const key = await credentialKey(services(c).config);
          if (!key) {
            return c.json({ error: "encryption_not_configured" }, 503);
          }
          try {
            apiKey = await decryptCredential(key, row.apiKey);
          } catch (error) {
            if (error instanceof CredentialError) {
              return c.json(
                {
                  ok: false,
                  error: {
                    code: "credential_error",
                    message: "Stored credential could not be decrypted",
                  },
                },
                200,
              );
            }
            throw error;
          }
        }
        result = await annotateWithOpenAI(
          { endpoint: row.endpoint, model: row.model, apiKey },
          prompt,
          levels - 1,
          fetchImpl,
        );
      }
      return c.json({ ok: true, grade: result.grade, reason: result.reason });
    } catch (error) {
      if (error instanceof LlmError) {
        return c.json(
          { ok: false, error: { code: error.code, message: error.message } },
          200,
        );
      }
      throw error;
    }
  },
);

export default app;
