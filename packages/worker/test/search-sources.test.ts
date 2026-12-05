/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { SEARCH_SOURCE_PRESETS } from "@queryjudge/core/connector/presets";
import {
  fetchProducts,
  requestTplSchema,
  responseMapSchema,
} from "@queryjudge/core/connector/rest";
import { decryptCredential, loadCredentialKey } from "@queryjudge/core/crypto/credentials";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  evalRounds,
  memberships,
  searchSources,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { setSearchFetchImpl } from "@queryjudge/core/routes/search-sources";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      CREDENTIAL_KEY?: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";
const HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const PLAINTEXT = "ApiKey super-secret-value";
const PLAINTEXT_2 = "ApiKey rotated-secret-value";
const QUERY_SECRET = "query-token-supersecret";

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

const sourcesPath = (pid: string = projectId) =>
  `/api/projects/${pid}/search-sources`;

function esRequestTpl() {
  return {
    method: "POST",
    path: "/_search",
    headers: {},
    query_params: {},
    body: '{"size": {{size}}, "query": {"match": {"title": "{{query_json}}"}}}',
  };
}

function esResponseMap() {
  return {
    items: "$.hits.hits[*]",
    fields: {
      product_id: "$._source.id",
      title: "$._source.title",
      category: "$._source.category",
    },
  };
}

function createBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name: "Main ES",
    type: "elasticsearch",
    endpoint: "https://es.example.com:9200/products",
    auth_config: { type: "header", name: "Authorization", value: PLAINTEXT },
    request_tpl: esRequestTpl(),
    response_map: esResponseMap(),
    ...overrides,
  };
}

function createSource(
  cookie: string,
  body: unknown = createBody(),
  pid: string = projectId,
): Promise<Response> {
  return api(sourcesPath(pid), {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

async function createSourceId(
  cookie: string = pmCookie,
  body: unknown = createBody(),
): Promise<string> {
  const res = await createSource(cookie, body);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function storedRow(sid: string) {
  const rows = await db
    .select()
    .from(searchSources)
    .where(eq(searchSources.id, sid))
    .limit(1);
  return rows[0];
}

async function decryptedStoredValue(sid: string): Promise<string> {
  const row = await storedRow(sid);
  const auth = JSON.parse(row.authConfig) as { value: string };
  const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
  return decryptCredential(key, auth.value);
}

function esHitsFixture(count: number) {
  return {
    hits: {
      total: { value: count },
      hits: Array.from({ length: count }, (_, i) => ({
        _id: String(i + 1),
        _source: {
          id: `p${i + 1}`,
          title: `Product ${i + 1}`,
          category: "electronics",
        },
      })),
    },
  };
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

/** Module-level fetch injection for the connection-test endpoint: installs
 *  `impl` as the fetch used by the route and records calls. */
function stubRouteFetch(
  impl: (url: string, init: RequestInit) => Promise<Response> | Response,
): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  setSearchFetchImpl((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const initOrEmpty = init ?? {};
    calls.push({ url, init: initOrEmpty });
    return impl(url, initOrEmpty);
  }) as typeof fetch);
  return { calls };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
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

  for (const name of ["sources-target", "sources-other"]) {
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    if (name === "sources-target") {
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
  setSearchFetchImpl(null);
  env.CREDENTIAL_KEY = HEX_KEY;
});

// ---------------------------------------------------------------------------
// GET /api/search-source-templates
// ---------------------------------------------------------------------------

describe("GET /api/search-source-templates", () => {
  it("returns 401 without a session", async () => {
    const res = await api("/api/search-source-templates");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("returns the three presets to any authenticated role (incl. rater)", async () => {
    const res = await api("/api/search-source-templates", {
      cookie: raterCookie,
    });
    expect(res.status).toBe(200);
    const { templates } = (await res.json()) as {
      templates: Array<{
        type: string;
        name: string;
        request_tpl: unknown;
        response_map: unknown;
      }>;
    };
    expect(templates.map((t) => t.type)).toEqual([
      "generic",
      "elasticsearch",
      "solr",
    ]);
    for (const t of templates) {
      expect(typeof t.name).toBe("string");
      expect(requestTplSchema.safeParse(t.request_tpl).success).toBe(true);
      expect(responseMapSchema.safeParse(t.response_map).success).toBe(true);
    }
    const es = templates.find((t) => t.type === "elasticsearch")!;
    expect((es.request_tpl as { body: string }).body).toContain("{{query_json}}");
    expect((es.response_map as { items: string }).items).toBe("$.hits.hits[*]");
    const solr = templates.find((t) => t.type === "solr")!;
    expect((solr.response_map as { items: string }).items).toBe(
      "$.response.docs[*]",
    );
    const generic = templates.find((t) => t.type === "generic")!;
    expect((generic.response_map as { items: string }).items).toBe("$.data[*]");
  });

  it("presets extract products from typical engine payloads", async () => {
    const cases: Array<{
      type: string;
      fixture: unknown;
      expectIds: string[];
    }> = [
      {
        type: "generic",
        fixture: {
          data: [
            {
              id: "g1",
              title: "Generic 1",
              category: "c",
              image_url: "http://img/g1",
              price: "9.9",
            },
          ],
        },
        expectIds: ["g1"],
      },
      {
        type: "elasticsearch",
        fixture: {
          hits: {
            hits: [
              {
                _id: "1",
                _source: {
                  id: "e1",
                  title: "ES 1",
                  category: "electronics",
                  image_url: "http://img/e1",
                  price: 100,
                },
              },
            ],
          },
        },
        expectIds: ["e1"],
      },
      {
        type: "solr",
        fixture: {
          response: {
            numFound: 1,
            docs: [{ id: "s1", title: "Solr 1" }],
          },
        },
        expectIds: ["s1"],
      },
    ];
    for (const { type, fixture, expectIds } of cases) {
      const preset = SEARCH_SOURCE_PRESETS.find((p) => p.type === type)!;
      const fetchFn = (async () => jsonResponse(fixture)) as typeof fetch;
      const products = await fetchProducts(fetchFn, {
        endpoint: "https://search.example.com",
        auth: { type: "none", name: "", value: "" },
        requestTpl: preset.request_tpl,
        responseMap: preset.response_map,
        queryText: "phone",
        topN: 20,
      });
      expect(products.map((p) => p.product_id)).toEqual(expectIds);
    }
  });
});

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

describe("search source CRUD", () => {
  it("creates a source, encrypts the credential and returns a masked object", async () => {
    const res = await createSource(adminCookie);
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(PLAINTEXT);
    const body = JSON.parse(text) as {
      id: string;
      name: string;
      type: string;
      endpoint: string;
      auth_config: { type: string; name: string; value: string };
      request_tpl: unknown;
      response_map: unknown;
      created_at: string;
      updated_at: string;
    };
    expect(Object.keys(body).sort()).toEqual([
      "auth_config",
      "created_at",
      "endpoint",
      "id",
      "name",
      "request_tpl",
      "response_map",
      "type",
      "updated_at",
    ]);
    expect(body.name).toBe("Main ES");
    expect(body.type).toBe("elasticsearch");
    expect(body.auth_config).toEqual({
      type: "header",
      name: "Authorization",
      value: "••••",
    });
    expect(typeof body.created_at).toBe("string");

    // Stored auth_config is a JSON string whose value is enc:v1 ciphertext
    // that decrypts back to the plaintext with CREDENTIAL_KEY.
    const row = await storedRow(body.id);
    const storedAuth = JSON.parse(row.authConfig) as {
      type: string;
      name: string;
      value: string;
    };
    expect(storedAuth).toMatchObject({ type: "header", name: "Authorization" });
    expect(storedAuth.value).toMatch(/^enc:v1:/);
    expect(row.authConfig).not.toContain(PLAINTEXT);
    expect(await decryptedStoredValue(body.id)).toBe(PLAINTEXT);
  });

  it("rejects invalid bodies with 400", async () => {
    // missing name
    expect(
      (await createSource(pmCookie, createBody({ name: undefined }))).status,
    ).toBe(400);
    // blank name
    expect((await createSource(pmCookie, createBody({ name: "  " }))).status).toBe(400);
    // unknown source type
    expect((await createSource(pmCookie, createBody({ type: "algolia" }))).status).toBe(400);
    // mapping path not starting with $
    expect(
      (
        await createSource(
          pmCookie,
          createBody({
            response_map: { items: "hits.hits", fields: { product_id: "$.id" } },
          }),
        )
      ).status,
    ).toBe(400);
    // malformed mapping path
    expect(
      (
        await createSource(
          pmCookie,
          createBody({
            response_map: { items: "$.hits[", fields: { product_id: "$.id" } },
          }),
        )
      ).status,
    ).toBe(400);
  });

  it("requires credential name/value for header/query auth", async () => {
    const noValue = await createSource(
      pmCookie,
      createBody({
        auth_config: { type: "header", name: "Authorization", value: "" },
      }),
    );
    expect(noValue.status).toBe(400);
    expect(await noValue.json()).toEqual({ error: "invalid_auth_config" });

    const noName = await createSource(
      pmCookie,
      createBody({
        auth_config: { type: "query", name: "", value: "x" },
      }),
    );
    expect(noName.status).toBe(400);
    expect(await noName.json()).toEqual({ error: "invalid_auth_config" });
  });

  it("stores type 'none' auth unencrypted and needs no key for it", async () => {
    delete env.CREDENTIAL_KEY;
    const res = await createSource(
      pmCookie,
      createBody({ auth_config: { type: "none", name: "", value: "" } }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      id: string;
      auth_config: { type: string; name: string; value: string };
    };
    expect(body.auth_config).toEqual({ type: "none", name: "", value: "" });
    const row = await storedRow(body.id);
    expect(JSON.parse(row.authConfig)).toEqual({
      type: "none",
      name: "",
      value: "",
    });
  });

  it("fails closed with 503 encryption_not_configured when the key is missing", async () => {
    delete env.CREDENTIAL_KEY;
    const before = await db.select().from(searchSources);
    const res = await createSource(pmCookie);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "encryption_not_configured" });
    // Nothing was persisted.
    const after = await db.select().from(searchSources);
    expect(after).toHaveLength(before.length);
  });

  it("lists sources with masked auth_config", async () => {
    const a = await createSourceId();
    const b = await createSourceId(
      pmCookie,
      createBody({
        name: "Secondary",
        auth_config: { type: "none", name: "", value: "" },
      }),
    );
    const res = await api(sourcesPath(), { cookie: pmCookie });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(PLAINTEXT);
    const { items } = JSON.parse(text) as {
      items: Array<{
        id: string;
        auth_config: { type: string; name: string; value: string };
      }>;
    };
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(a)?.auth_config).toEqual({
      type: "header",
      name: "Authorization",
      value: "••••",
    });
    expect(byId.get(b)?.auth_config).toEqual({
      type: "none",
      name: "",
      value: "",
    });
    // A source of project 1 does not show up in project 2's list.
    const res2 = await api(sourcesPath(project2Id), { cookie: pmCookie });
    const { items: items2 } = (await res2.json()) as { items: Array<{ id: string }> };
    expect(items2.some((i) => i.id === a)).toBe(false);
  });

  it("patch keeps the stored credential when auth.value is omitted", async () => {
    const sid = await createSourceId();
    const before = await storedRow(sid);

    // name-only patch: auth_config untouched
    const renamed = await api(`${sourcesPath()}/${sid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ name: "Renamed" }),
    });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as { name: string }).name).toBe("Renamed");
    expect((await storedRow(sid)).authConfig).toBe(before.authConfig);

    // auth patch without value: ciphertext preserved, name updated
    const res = await api(`${sourcesPath()}/${sid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({
        auth_config: { type: "header", name: "X-Api-Key" },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      auth_config: { type: string; name: string; value: string };
    };
    expect(body.auth_config).toEqual({
      type: "header",
      name: "X-Api-Key",
      value: "••••",
    });
    const after = await storedRow(sid);
    const storedAuth = JSON.parse(after.authConfig) as { value: string };
    expect(storedAuth.value).toBe(
      (JSON.parse(before.authConfig) as { value: string }).value,
    );
    expect(await decryptedStoredValue(sid)).toBe(PLAINTEXT);
  });

  it("patch re-encrypts when a new auth.value is provided", async () => {
    const sid = await createSourceId();
    const before = await storedRow(sid);
    const res = await api(`${sourcesPath()}/${sid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({
        auth_config: {
          type: "header",
          name: "Authorization",
          value: PLAINTEXT_2,
        },
      }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(PLAINTEXT);
    expect(text).not.toContain(PLAINTEXT_2);
    const after = await storedRow(sid);
    expect(after.authConfig).not.toBe(before.authConfig);
    expect(await decryptedStoredValue(sid)).toBe(PLAINTEXT_2);
  });

  it("patch can switch auth to 'none' and clears the stored secret", async () => {
    const sid = await createSourceId();
    const res = await api(`${sourcesPath()}/${sid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ auth_config: { type: "none" } }),
    });
    expect(res.status).toBe(200);
    const row = await storedRow(sid);
    expect(JSON.parse(row.authConfig)).toEqual({
      type: "none",
      name: "",
      value: "",
    });
  });

  it("patch from 'none' to a credential type requires a value", async () => {
    const sid = await createSourceId(
      pmCookie,
      createBody({ auth_config: { type: "none", name: "", value: "" } }),
    );
    const res = await api(`${sourcesPath()}/${sid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({
        auth_config: { type: "header", name: "Authorization" },
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_auth_config" });
  });

  it("patch rejects an empty body and unknown ids", async () => {
    const sid = await createSourceId();
    const empty = await api(`${sourcesPath()}/${sid}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({}),
    });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "invalid_request" });

    const missing = await api(`${sourcesPath()}/${crypto.randomUUID()}`, {
      method: "PATCH",
      cookie: pmCookie,
      body: JSON.stringify({ name: "x" }),
    });
    expect(missing.status).toBe(404);
  });

  it("deletes an unreferenced source (204) and rejects unknown ids", async () => {
    const sid = await createSourceId();
    const res = await api(`${sourcesPath()}/${sid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(204);
    expect(await storedRow(sid)).toBeUndefined();

    const again = await api(`${sourcesPath()}/${sid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(again.status).toBe(404);
  });

  it("returns 409 source_in_use when a round references the source", async () => {
    const sid = await createSourceId();
    await db.insert(evalRounds).values({
      id: crypto.randomUUID(),
      projectId,
      name: "collecting-round",
      searchSourceId: sid,
    });
    const res = await api(`${sourcesPath()}/${sid}`, {
      method: "DELETE",
      cookie: pmCookie,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "source_in_use" });
    expect(await storedRow(sid)).toBeDefined();
  });

  it("scopes sources to the project: cross-project ids are 404", async () => {
    const sid = await createSourceId();
    for (const method of ["PATCH", "DELETE"] as const) {
      const res = await api(`${sourcesPath(project2Id)}/${sid}`, {
        method,
        cookie: pmCookie,
        body: method === "PATCH" ? JSON.stringify({ name: "x" }) : undefined,
      });
      expect(res.status).toBe(404);
    }
  });
});

// ---------------------------------------------------------------------------
// permissions / tenancy
// ---------------------------------------------------------------------------

describe("permissions and tenancy", () => {
  it("returns 401 without a session", async () => {
    expect((await api(sourcesPath())).status).toBe(401);
    expect((await createSource("", createBody())).status).toBe(401);
  });

  it("returns 403 for raters and arbitrators on all CRUD/test endpoints", async () => {
    const sid = await createSourceId();
    for (const cookie of [raterCookie, arbitratorCookie]) {
      expect((await api(sourcesPath(), { cookie })).status).toBe(403);
      expect((await createSource(cookie)).status).toBe(403);
      expect(
        (
          await api(`${sourcesPath()}/${sid}`, {
            method: "PATCH",
            cookie,
            body: JSON.stringify({ name: "x" }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(`${sourcesPath()}/${sid}`, { method: "DELETE", cookie })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(`${sourcesPath()}/${sid}/test`, {
            method: "POST",
            cookie,
            body: JSON.stringify({ query_text: "phone" }),
          })
        ).status,
      ).toBe(403);
    }
  });

  it("returns 404 for a project owned by another tenant", async () => {
    const sid = await createSourceId();
    expect((await api(sourcesPath(), { cookie: otherTenantCookie })).status).toBe(404);
    expect((await createSource(otherTenantCookie)).status).toBe(404);
    expect(
      (
        await api(`${sourcesPath()}/${sid}`, {
          method: "PATCH",
          cookie: otherTenantCookie,
          body: JSON.stringify({ name: "x" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api(`${sourcesPath()}/${sid}`, {
          method: "DELETE",
          cookie: otherTenantCookie,
        })
      ).status,
    ).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// POST /api/projects/:id/search-sources/:sid/test
// ---------------------------------------------------------------------------

describe("connection test endpoint", () => {
  it("fetches with the decrypted credential and returns count + sample", async () => {
    const sid = await createSourceId();
    const { calls } = stubRouteFetch(() => jsonResponse(esHitsFixture(2)));

    const res = await api(`${sourcesPath()}/${sid}/test`, {
      method: "POST",
      cookie: pmCookie,
      body: JSON.stringify({ query_text: "phone" }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(PLAINTEXT);
    const body = JSON.parse(text) as {
      ok: boolean;
      count: number;
      sample: Array<{ product_id: string; title: string | null; rank: number }>;
    };
    expect(body.ok).toBe(true);
    expect(body.count).toBe(2);
    expect(body.sample).toHaveLength(2);
    expect(body.sample[0]).toMatchObject({
      product_id: "p1",
      title: "Product 1",
      rank: 1,
    });

    // The outbound request carried the decrypted credential and the
    // {{query_json}}-rendered body.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://es.example.com:9200/products/_search");
    expect(calls[0].init.method).toBe("POST");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(PLAINTEXT);
    const sentBody = JSON.parse(String(calls[0].init.body)) as {
      size: number;
      query: { match: { title: string } };
    };
    expect(sentBody.size).toBe(20);
    expect(sentBody.query.match.title).toBe("phone");
  });

  it("caps the sample at 3 while count reflects all mapped products", async () => {
    const sid = await createSourceId();
    stubRouteFetch(() => jsonResponse(esHitsFixture(5)));
    const res = await api(`${sourcesPath()}/${sid}/test`, {
      method: "POST",
      cookie: pmCookie,
      body: JSON.stringify({ query_text: "phone" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      count: number;
      sample: unknown[];
    };
    expect(body.count).toBe(5);
    expect(body.sample).toHaveLength(3);
  });

  it("returns ok:false with the connector error on HTTP failure", async () => {
    const sid = await createSourceId();
    stubRouteFetch(() => jsonResponse({ error: "boom" }, 503));
    const res = await api(`${sourcesPath()}/${sid}/test`, {
      method: "POST",
      cookie: pmCookie,
      body: JSON.stringify({ query_text: "phone" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: false,
      error: {
        code: "http_error",
        message: "Search endpoint returned HTTP 503",
      },
    });
  });

  it("sanitizes the credential out of fetch failure messages", async () => {
    const sid = await createSourceId(
      pmCookie,
      createBody({
        auth_config: { type: "query", name: "apikey", value: QUERY_SECRET },
      }),
    );
    stubRouteFetch((url) => {
      throw new Error(`connect ECONNREFUSED ${url}`);
    });
    const res = await api(`${sourcesPath()}/${sid}/test`, {
      method: "POST",
      cookie: pmCookie,
      body: JSON.stringify({ query_text: "phone" }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(QUERY_SECRET);
    const body = JSON.parse(text) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("fetch_failed");
    expect(body.error.message).toContain("[redacted]");
  });

  it("works without CREDENTIAL_KEY for type 'none' sources", async () => {
    const sid = await createSourceId(
      pmCookie,
      createBody({ auth_config: { type: "none", name: "", value: "" } }),
    );
    delete env.CREDENTIAL_KEY;
    stubRouteFetch(() => jsonResponse(esHitsFixture(1)));
    const res = await api(`${sourcesPath()}/${sid}/test`, {
      method: "POST",
      cookie: pmCookie,
      body: JSON.stringify({ query_text: "phone" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it("fails closed with 503 when the credential cannot be decrypted (no key)", async () => {
    const sid = await createSourceId();
    delete env.CREDENTIAL_KEY;
    const res = await api(`${sourcesPath()}/${sid}/test`, {
      method: "POST",
      cookie: pmCookie,
      body: JSON.stringify({ query_text: "phone" }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "encryption_not_configured" });
  });

  it("returns ok:false credential_error when the stored secret is undecryptable", async () => {
    const sid = await createSourceId();
    // Tamper with the stored ciphertext (simulates key rotation / corruption).
    const row = await storedRow(sid);
    const auth = JSON.parse(row.authConfig) as {
      type: string;
      name: string;
      value: string;
    };
    const idx = auth.value.lastIndexOf(":") + 1;
    const flipped = auth.value[idx] === "A" ? "B" : "A";
    auth.value = auth.value.slice(0, idx) + flipped + auth.value.slice(idx + 1);
    await db
      .update(searchSources)
      .set({ authConfig: JSON.stringify(auth) })
      .where(eq(searchSources.id, sid));

    stubRouteFetch(() => jsonResponse(esHitsFixture(1)));
    const res = await api(`${sourcesPath()}/${sid}/test`, {
      method: "POST",
      cookie: pmCookie,
      body: JSON.stringify({ query_text: "phone" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: false,
      error: {
        code: "credential_error",
        message: "Stored credential could not be decrypted",
      },
    });
  });

  it("requires query_text and an existing source", async () => {
    const sid = await createSourceId();
    expect(
      (
        await api(`${sourcesPath()}/${sid}/test`, {
          method: "POST",
          cookie: pmCookie,
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api(`${sourcesPath()}/${crypto.randomUUID()}/test`, {
          method: "POST",
          cookie: pmCookie,
          body: JSON.stringify({ query_text: "phone" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api(`${sourcesPath(project2Id)}/${sid}/test`, {
          method: "POST",
          cookie: pmCookie,
          body: JSON.stringify({ query_text: "phone" }),
        })
      ).status,
    ).toBe(404);
  });
});
