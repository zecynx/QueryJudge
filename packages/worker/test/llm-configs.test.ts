/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { decryptCredential, loadCredentialKey } from "@queryjudge/core/crypto/credentials";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  judgments,
  llmCalibrationRuns,
  llmConfigs,
  llmJobs,
  memberships,
  pairs,
  productSnapshots,
  projects,
  queries,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { DEFAULT_PROMPT_TEMPLATE } from "@queryjudge/core/llm/prompt";
import { setLlmFetchImpl } from "@queryjudge/core/routes/llm-configs";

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
const PLAINTEXT = "sk-super-secret-key";
const PLAINTEXT_2 = "sk-rotated-secret-key";

let db: DrizzleDb;
let tenantId = "";
let projectId = "";
let project2Id = "";
let adminCookie = "";
let pmCookie = "";
let raterCookie = "";
let arbitratorCookie = "";
let otherTenantCookie = "";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function makeUser(
  email: string,
  role: MembershipRole,
  forTenant: string,
): Promise<string> {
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
  const token = await createSession(env.SESSIONS, { userId, tenantId: forTenant });
  return `re_session=${token}`;
}

function api(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

const configsPath = (pid: string = projectId) =>
  `/api/projects/${pid}/llm-configs`;

function createBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name: "GPT-4o mini",
    provider: "openai_compatible",
    endpoint: "https://llm.example.com/v1",
    model: "gpt-4o-mini",
    api_key: PLAINTEXT,
    ...overrides,
  };
}

function createConfig(
  cookie: string,
  body: unknown = createBody(),
  pid: string = projectId,
): Promise<Response> {
  return api(configsPath(pid), {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

async function createConfigId(
  cookie: string = pmCookie,
  body: unknown = createBody(),
): Promise<string> {
  const res = await createConfig(cookie, body);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function storedRow(cid: string) {
  const rows = await db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.id, cid))
    .limit(1);
  return rows[0];
}

async function decryptedStoredKey(cid: string): Promise<string> {
  const row = await storedRow(cid);
  const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
  return decryptCredential(key, row.apiKey!);
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

/** Module-level fetch injection for the test endpoint: installs `impl` as
 *  the fetch used by the route and records calls. */
function stubRouteFetch(
  impl: (url: string, init: RequestInit) => Promise<Response> | Response,
): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  setLlmFetchImpl((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const initOrEmpty = init ?? {};
    calls.push({ url, init: initOrEmpty });
    return impl(url, initOrEmpty);
  }) as typeof fetch);
  return { calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function chatPayload(content: unknown): unknown {
  return { choices: [{ message: { content } }] };
}

function testBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    query_text: "蓝牙耳机",
    product: {
      title: "索尼 WH-1000XM5",
      category: "数码",
      price: "1999",
      attrs: { color: "黑" },
    },
    ...overrides,
  };
}

function runTest(
  cid: string,
  cookie: string = pmCookie,
  body: unknown = testBody(),
  pid: string = projectId,
): Promise<Response> {
  return api(`${configsPath(pid)}/${cid}/test`, {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

/** Seeds the minimal pair graph plus one source='llm' judgment attributed to
 *  `configId` (the DELETE reference check reads judgments.llm_config_id). */
async function seedLlmJudgment(configId: string): Promise<void> {
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "q",
    hash: crypto.randomUUID(),
  });
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({ id: roundId, projectId, name: "R" });
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId: "p1",
    title: "T",
    fingerprint: "fp",
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId: "p1",
    snapshotId,
    rank: 1,
  });
  await db.insert(judgments).values({
    id: crypto.randomUUID(),
    pairId,
    source: "llm",
    grade: 2,
    llmConfigId: configId,
  });
}

/** Seeds the minimal pair graph plus one llm_jobs row attributed to
 *  `configId` (the DELETE reference check reads llm_jobs.llm_config_id). The
 *  round's config stays "{}" so the round-reference check cannot fire. */
async function seedLlmJob(configId: string): Promise<void> {
  const queryId = crypto.randomUUID();
  await db.insert(queries).values({
    id: queryId,
    projectId,
    text: "q",
    hash: crypto.randomUUID(),
  });
  const roundId = crypto.randomUUID();
  await db.insert(evalRounds).values({ id: roundId, projectId, name: "R" });
  const snapshotId = crypto.randomUUID();
  await db.insert(productSnapshots).values({
    id: snapshotId,
    projectId,
    productId: "p1",
    title: "T",
    fingerprint: "fp",
    roundId,
  });
  const pairId = crypto.randomUUID();
  await db.insert(pairs).values({
    id: pairId,
    roundId,
    queryId,
    productId: "p1",
    snapshotId,
    rank: 1,
  });
  await db.insert(llmJobs).values({
    id: crypto.randomUUID(),
    roundId,
    pairId,
    llmConfigId: configId,
    promptVersion: 1,
  });
}

function insertRoundReferencing(
  configId: string,
  status: "draft" | "done",
): Promise<unknown> {
  return db.insert(evalRounds).values({
    id: crypto.randomUUID(),
    projectId,
    name: `${status}-round`,
    status,
    config: JSON.stringify({
      judging: { mode: "human_llm", llm_config_ids: [configId] },
    }),
  });
}

// ---------------------------------------------------------------------------
// setup
// ---------------------------------------------------------------------------

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
  env.CREDENTIAL_KEY = HEX_KEY;

  const res = await SELF.fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
    }),
  });
  expect(res.status).toBe(200);
  adminCookie = res.headers.get("set-cookie")!.split(";")[0];

  const adminRows = await db
    .select({ tenantId: users.tenantId })
    .from(users)
    .where(eq(users.email, "admin@example.com"));
  tenantId = adminRows[0].tenantId;

  for (const name of ["llm-target", "llm-other"]) {
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    if (name === "llm-target") {
      projectId = id;
    } else {
      project2Id = id;
    }
  }

  pmCookie = await makeUser("pm@example.com", "project_manager", tenantId);
  raterCookie = await makeUser("rater@example.com", "rater", tenantId);
  arbitratorCookie = await makeUser("arb@example.com", "arbitrator", tenantId);

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = await makeUser(
    "other@example.com",
    "tenant_admin",
    otherTenantId,
  );
});

afterEach(() => {
  setLlmFetchImpl(null);
  env.CREDENTIAL_KEY = HEX_KEY;
  delete env.AI;
});

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

describe("llm config CRUD", () => {
  it("creates a config with the default template, encrypts the api key and masks the response", async () => {
    const res = await createConfig(adminCookie);
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(PLAINTEXT);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      "api_key",
      "created_at",
      "enabled",
      "endpoint",
      "id",
      "model",
      "name",
      "prompt_template",
      "prompt_version",
      "provider",
      "updated_at",
    ]);
    expect(body).toMatchObject({
      name: "GPT-4o mini",
      provider: "openai_compatible",
      endpoint: "https://llm.example.com/v1",
      model: "gpt-4o-mini",
      api_key: "••••",
      enabled: true,
      prompt_template: DEFAULT_PROMPT_TEMPLATE,
      prompt_version: 1,
    });
    expect(typeof body.created_at).toBe("string");

    // The stored row carries the enc:v1 ciphertext, never the plaintext.
    const row = await storedRow(body.id as string);
    expect(row.apiKey).toMatch(/^enc:v1:/);
    expect(row.apiKey).not.toContain(PLAINTEXT);
    expect(row.promptTemplate).toBe(DEFAULT_PROMPT_TEMPLATE);
    expect(row.promptVersion).toBe(1);
    expect(await decryptedStoredKey(body.id as string)).toBe(PLAINTEXT);
  });

  it("creates a workers_ai config without endpoint/api key (custom template kept)", async () => {
    const res = await createConfig(
      pmCookie,
      createBody({
        name: "Llama",
        provider: "workers_ai",
        endpoint: undefined,
        model: "@cf/meta/llama-3.1-8b-instruct",
        api_key: undefined,
        prompt_template: "自定义模板 {{query}} {{title}}",
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      provider: "workers_ai",
      endpoint: null,
      model: "@cf/meta/llama-3.1-8b-instruct",
      api_key: "",
      prompt_template: "自定义模板 {{query}} {{title}}",
      prompt_version: 1,
    });
    const row = await storedRow(body.id as string);
    expect(row.apiKey).toBeNull();
    expect(row.endpoint).toBeNull();
  });

  it("rejects invalid bodies with 400", async () => {
    // missing name
    expect(
      (await createConfig(pmCookie, createBody({ name: undefined }))).status,
    ).toBe(400);
    // blank name
    expect(
      (await createConfig(pmCookie, createBody({ name: "  " }))).status,
    ).toBe(400);
    // unknown provider
    expect(
      (await createConfig(pmCookie, createBody({ provider: "anthropic" })))
        .status,
    ).toBe(400);
    // openai_compatible without endpoint
    expect(
      (await createConfig(pmCookie, createBody({ endpoint: undefined })))
        .status,
    ).toBe(400);
    // missing model
    expect(
      (await createConfig(pmCookie, createBody({ model: undefined }))).status,
    ).toBe(400);
  });

  it("fails closed with 503 encryption_not_configured when writing a key without CREDENTIAL_KEY", async () => {
    delete env.CREDENTIAL_KEY;
    const before = await db.select().from(llmConfigs);
    const res = await createConfig(pmCookie);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "encryption_not_configured" });
    const after = await db.select().from(llmConfigs);
    expect(after).toHaveLength(before.length);
  });

  it("creates a keyless config without CREDENTIAL_KEY", async () => {
    delete env.CREDENTIAL_KEY;
    const res = await createConfig(
      pmCookie,
      createBody({ api_key: undefined }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; api_key: string };
    expect(body.api_key).toBe("");
    expect((await storedRow(body.id)).apiKey).toBeNull();
  });

  it("lists configs masked; readable by any authenticated role", async () => {
    const a = await createConfigId();
    const b = await createConfigId(
      pmCookie,
      createBody({
        name: "Keyless",
        api_key: undefined,
        prompt_template: "tpl-b",
      }),
    );
    for (const cookie of [adminCookie, pmCookie, raterCookie, arbitratorCookie]) {
      const res = await api(configsPath(), { cookie });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(PLAINTEXT);
      const { configs } = JSON.parse(text) as {
        configs: Array<{ id: string; api_key: string }>;
      };
      const byId = new Map(configs.map((cfg) => [cfg.id, cfg]));
      expect(byId.get(a)?.api_key).toBe("••••");
      expect(byId.get(b)?.api_key).toBe("");
    }
    // A config of project 1 does not show up in project 2's list.
    const res2 = await api(configsPath(project2Id), { cookie: pmCookie });
    const { configs: configs2 } = (await res2.json()) as {
      configs: Array<{ id: string }>;
    };
    expect(configs2.some((cfg) => cfg.id === a)).toBe(false);
  });

  it("patch updates fields without touching template version or stored key", async () => {
    const cid = await createConfigId();
    const before = await storedRow(cid);

    const res = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ name: "Renamed", enabled: false }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      name: string;
      enabled: boolean;
      prompt_version: number;
      api_key: string;
    };
    expect(body).toMatchObject({
      name: "Renamed",
      enabled: false,
      prompt_version: 1,
      api_key: "••••",
    });

    const after = await storedRow(cid);
    expect(after.promptVersion).toBe(1);
    expect(after.promptTemplate).toBe(before.promptTemplate);
    expect(after.apiKey).toBe(before.apiKey);
  });

  it("patch bumps prompt_version only when the template actually changes", async () => {
    const cid = await createConfigId();

    const changed = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ prompt_template: "新模板 {{query}}" }),
    });
    expect(changed.status).toBe(200);
    expect(
      ((await changed.json()) as { prompt_version: number }).prompt_version,
    ).toBe(2);

    // Same template again → version stays.
    const same = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ prompt_template: "新模板 {{query}}" }),
    });
    expect(same.status).toBe(200);
    expect(
      ((await same.json()) as { prompt_version: number }).prompt_version,
    ).toBe(2);

    // Unrelated patch → version stays.
    const renamed = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ name: "x" }),
    });
    expect(
      ((await renamed.json()) as { prompt_version: number }).prompt_version,
    ).toBe(2);
    expect((await storedRow(cid)).promptTemplate).toBe("新模板 {{query}}");
  });

  it("patch keeps the stored key when api_key is omitted/empty and re-encrypts when provided", async () => {
    const cid = await createConfigId();
    const before = await storedRow(cid);

    // omitted
    const omitted = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ name: "keep-key" }),
    });
    expect(omitted.status).toBe(200);
    expect((await storedRow(cid)).apiKey).toBe(before.apiKey);

    // empty string
    const emptied = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ api_key: "" }),
    });
    expect(emptied.status).toBe(200);
    expect((await storedRow(cid)).apiKey).toBe(before.apiKey);
    expect(await decryptedStoredKey(cid)).toBe(PLAINTEXT);

    // new value → re-encrypted, response never echoes it
    const rotated = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ api_key: PLAINTEXT_2 }),
    });
    expect(rotated.status).toBe(200);
    const text = await rotated.text();
    expect(text).not.toContain(PLAINTEXT);
    expect(text).not.toContain(PLAINTEXT_2);
    const after = await storedRow(cid);
    expect(after.apiKey).not.toBe(before.apiKey);
    expect(after.apiKey).toMatch(/^enc:v1:/);
    expect(await decryptedStoredKey(cid)).toBe(PLAINTEXT_2);
  });

  it("patch fails closed with 503 when rotating the key without CREDENTIAL_KEY", async () => {
    const cid = await createConfigId();
    const before = await storedRow(cid);
    delete env.CREDENTIAL_KEY;
    const res = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ api_key: PLAINTEXT_2 }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "encryption_not_configured" });
    expect((await storedRow(cid)).apiKey).toBe(before.apiKey);
  });

  it("patch validates the merged provider/endpoint combination", async () => {
    const cid = await createConfigId(
      pmCookie,
      createBody({
        provider: "workers_ai",
        endpoint: undefined,
        api_key: undefined,
        model: "@cf/meta/llama-3.1-8b-instruct",
      }),
    );
    // workers_ai → openai_compatible without an endpoint is invalid.
    const missing = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ provider: "openai_compatible" }),
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "invalid_params" });

    // …but providing one in the same patch is fine.
    const ok = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({
        provider: "openai_compatible",
        endpoint: "https://llm.example.com/v1",
      }),
    });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { endpoint: string }).endpoint).toBe(
      "https://llm.example.com/v1",
    );

    // Switching to workers_ai clears the stored endpoint.
    const back = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ provider: "workers_ai" }),
    });
    expect(back.status).toBe(200);
    expect(((await back.json()) as { endpoint: string | null }).endpoint).toBeNull();
  });

  it("patch rejects an empty body and unknown ids", async () => {
    const cid = await createConfigId();
    const empty = await api(`${configsPath()}/${cid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({}),
    });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "invalid_request" });

    const missing = await api(`${configsPath()}/${crypto.randomUUID()}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ name: "x" }),
    });
    expect(missing.status).toBe(404);
  });

  it("deletes an unreferenced config (204) and rejects unknown ids", async () => {
    const cid = await createConfigId();
    const res = await api(`${configsPath()}/${cid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(204);
    expect(await storedRow(cid)).toBeUndefined();

    const again = await api(`${configsPath()}/${cid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(again.status).toBe(404);
  });

  it("returns 409 config_in_use while a judgment references the config", async () => {
    const cid = await createConfigId();
    await seedLlmJudgment(cid);
    const res = await api(`${configsPath()}/${cid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "config_in_use" });
    expect(await storedRow(cid)).toBeDefined();
  });

  it("returns 409 config_in_use while a non-done round references the config", async () => {
    const cid = await createConfigId();
    await insertRoundReferencing(cid, "draft");
    const res = await api(`${configsPath()}/${cid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "config_in_use" });
    expect(await storedRow(cid)).toBeDefined();
  });

  it("ignores done rounds when checking round references", async () => {
    const cid = await createConfigId();
    await insertRoundReferencing(cid, "done");
    const res = await api(`${configsPath()}/${cid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(204);
    expect(await storedRow(cid)).toBeUndefined();
  });

  it("returns 409 config_in_use while an llm_job references the config", async () => {
    const cid = await createConfigId();
    await seedLlmJob(cid);
    const res = await api(`${configsPath()}/${cid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "config_in_use" });
    expect(await storedRow(cid)).toBeDefined();
  });

  it("returns 409 config_in_use while a calibration run references the config", async () => {
    const cid = await createConfigId();
    await db.insert(llmCalibrationRuns).values({
      id: crypto.randomUUID(),
      projectId,
      llmConfigId: cid,
      status: "done",
      promptVersion: 1,
      model: "gpt-4o-mini",
    });
    const res = await api(`${configsPath()}/${cid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "config_in_use" });
    expect(await storedRow(cid)).toBeDefined();
  });

  it("scopes configs to the project: cross-project ids are 404", async () => {
    const cid = await createConfigId();
    for (const method of ["PATCH", "DELETE"] as const) {
      const res = await api(`${configsPath(project2Id)}/${cid}`, {
        method,
        cookie: pmCookie,
        body: method === "PATCH" ? JSON.stringify({ name: "x" }) : undefined,
      });
      expect(res.status).toBe(404);
    }
    const test = await runTest(cid, pmCookie, testBody(), project2Id);
    expect(test.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// permissions / tenancy
// ---------------------------------------------------------------------------

describe("permissions and tenancy", () => {
  it("returns 401 without a session", async () => {
    expect((await api(configsPath())).status).toBe(401);
    expect((await createConfig("", createBody())).status).toBe(401);
  });

  it("returns 403 for raters and arbitrators on write endpoints", async () => {
    const cid = await createConfigId();
    for (const cookie of [raterCookie, arbitratorCookie]) {
      expect((await createConfig(cookie)).status).toBe(403);
      expect(
        (
          await api(`${configsPath()}/${cid}`, {
            method: "PATCH",
            cookie,
            body: JSON.stringify({ name: "x" }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(`${configsPath()}/${cid}`, { method: "DELETE", cookie })
        ).status,
      ).toBe(403);
      expect((await runTest(cid, cookie)).status).toBe(403);
    }
  });

  it("returns 404 for a project owned by another tenant", async () => {
    const cid = await createConfigId();
    expect(
      (await api(configsPath(), { cookie: otherTenantCookie })).status,
    ).toBe(404);
    expect((await createConfig(otherTenantCookie)).status).toBe(404);
    expect(
      (
        await api(`${configsPath()}/${cid}`, {
          method: "PATCH",
          cookie: otherTenantCookie,
          body: JSON.stringify({ name: "x" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api(`${configsPath()}/${cid}`, {
          method: "DELETE",
          cookie: otherTenantCookie,
        })
      ).status,
    ).toBe(404);
    expect((await runTest(cid, otherTenantCookie)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// POST /api/projects/:id/llm-configs/:cid/test
// ---------------------------------------------------------------------------

describe("test endpoint", () => {
  it("runs one live annotation with the decrypted key and the rendered prompt", async () => {
    const cid = await createConfigId();
    const { calls } = stubRouteFetch(() =>
      jsonResponse(chatPayload('{"grade": 2, "reason": "相关"}')),
    );

    const res = await runTest(cid);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(PLAINTEXT);
    expect(JSON.parse(text)).toEqual({
      ok: true,
      grade: 2,
      reason: "相关",
    });

    // The outbound request hit {endpoint}/chat/completions with the
    // decrypted Bearer key and a fully rendered prompt.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://llm.example.com/v1/chat/completions");
    const init = calls[0].init;
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      `Bearer ${PLAINTEXT}`,
    );
    const sent = JSON.parse(String(init.body)) as {
      model: string;
      temperature: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(sent.model).toBe("gpt-4o-mini");
    expect(sent.temperature).toBe(0);
    expect(sent.messages).toHaveLength(1);
    const prompt = sent.messages[0].content;
    expect(sent.messages[0].role).toBe("user");
    expect(prompt).toContain("蓝牙耳机");
    expect(prompt).toContain("索尼 WH-1000XM5");
    expect(prompt).toContain("数码");
    expect(prompt).toContain("1999");
    expect(prompt).toContain('{"color":"黑"}');
    // Default project grading_config is {"levels":4}.
    expect(prompt).toContain("0=无关, 1=边缘相关, 2=相关, 3=完全相关");
    expect(prompt).toContain("0 到 3");
    expect(prompt).not.toMatch(/\{\{[^{}]+\}\}/);
  });

  it("uses the project's grading_config levels for the prompt and max grade", async () => {
    await db
      .update(projects)
      .set({ gradingConfig: '{"levels":2}' })
      .where(eq(projects.id, projectId));
    try {
      const cid = await createConfigId();
      const { calls } = stubRouteFetch(() =>
        jsonResponse(chatPayload('{"grade": 1, "reason": "相关"}')),
      );
      const res = await runTest(cid);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, grade: 1, reason: "相关" });
      const sent = JSON.parse(String(calls[0].init.body)) as {
        messages: Array<{ content: string }>;
      };
      expect(sent.messages[0].content).toContain("0=无关, 1=相关");
      expect(sent.messages[0].content).toContain("0 到 1");
    } finally {
      await db
        .update(projects)
        .set({ gradingConfig: '{"levels":4}' })
        .where(eq(projects.id, projectId));
    }
  });

  it("passes provider errors through as { ok: false } without leaking the key", async () => {
    const cid = await createConfigId();
    stubRouteFetch(() => new Response("bad gateway", { status: 502 }));
    const res = await runTest(cid);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(PLAINTEXT);
    expect(JSON.parse(text)).toEqual({
      ok: false,
      error: { code: "http_error", message: "LLM endpoint returned HTTP 502" },
    });
  });

  it("passes invalid_response through when the model output violates the contract", async () => {
    const cid = await createConfigId();
    stubRouteFetch(() => jsonResponse(chatPayload("没有 JSON")));
    const res = await runTest(cid);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      error: { code: string };
    };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("invalid_response");
  });

  it("works for keyless configs without CREDENTIAL_KEY", async () => {
    const cid = await createConfigId(
      pmCookie,
      createBody({ api_key: undefined }),
    );
    delete env.CREDENTIAL_KEY;
    const { calls } = stubRouteFetch(() =>
      jsonResponse(chatPayload('{"grade": 3}')),
    );
    const res = await runTest(cid);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, grade: 3, reason: "" });
    expect(
      (calls[0].init.headers as Record<string, string>)["Authorization"],
    ).toBeUndefined();
  });

  it("fails closed with 503 when the stored key cannot be decrypted (no key)", async () => {
    const cid = await createConfigId();
    delete env.CREDENTIAL_KEY;
    const res = await runTest(cid);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "encryption_not_configured" });
  });

  it("returns not_configured for workers_ai configs when the AI binding is missing", async () => {
    const cid = await createConfigId(
      pmCookie,
      createBody({
        provider: "workers_ai",
        endpoint: undefined,
        api_key: undefined,
        model: "@cf/meta/llama-3.1-8b-instruct",
      }),
    );
    const res = await runTest(cid);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("not_configured");
  });

  it("runs workers_ai configs against the AI binding when present", async () => {
    const cid = await createConfigId(
      pmCookie,
      createBody({
        provider: "workers_ai",
        endpoint: undefined,
        api_key: undefined,
        model: "@cf/meta/llama-3.1-8b-instruct",
      }),
    );
    const aiCalls: Array<{ model: unknown; options: unknown }> = [];
    env.AI = {
      run: async (model: unknown, options: unknown) => {
        aiCalls.push({ model, options });
        return { response: '{"grade": 3, "reason": "完全相关"}' };
      },
    } as unknown as Ai;

    const res = await runTest(cid);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      grade: 3,
      reason: "完全相关",
    });
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0].model).toBe("@cf/meta/llama-3.1-8b-instruct");
    const options = aiCalls[0].options as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(options.messages[0].content).toContain("蓝牙耳机");
  });

  it("rejects missing query_text/product.title with 400 invalid_params", async () => {
    const cid = await createConfigId();
    stubRouteFetch(() => jsonResponse(chatPayload('{"grade": 1}')));
    for (const body of [
      {},
      { product: { title: "t" } },
      { query_text: "q" },
      { query_text: "q", product: {} },
      { query_text: "q", product: { title: "  " } },
    ]) {
      const res = await runTest(cid, pmCookie, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_params", issues: expect.any(Array) });
    }
  });

  it("returns 404 for unknown or cross-project configs", async () => {
    const cid = await createConfigId();
    expect((await runTest(crypto.randomUUID())).status).toBe(404);
    expect((await runTest(cid, pmCookie, testBody(), project2Id)).status).toBe(404);
  });
});
