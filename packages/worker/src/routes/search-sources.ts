// Search source management (M6 Task 4): CRUD for per-project search source
// configs, the preset-template listing, and a live connection test.
//
// Credential handling (see also src/crypto/credentials.ts):
// - auth_config arrives as `{ type, name, value }` with value in plaintext;
//   for type 'header'/'query' the value is AES-256-GCM encrypted before it
//   touches D1 (fail-closed 503 encryption_not_configured without
//   CREDENTIAL_KEY). Type 'none' is stored as-is with empty name/value.
// - Every response goes through maskAuthConfig — the value is never echoed
//   back, not even its length.
// - PATCH with auth.value omitted/empty keeps the stored ciphertext;
//   providing a value re-encrypts.

import { zValidator } from "../validation";
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { SEARCH_SOURCE_PRESETS } from "../connector/presets";
import {
  ConnectorError,
  fetchProducts,
  requestTplSchema,
  responseMapSchema,
} from "../connector/rest";
import {
  CredentialError,
  decryptCredential,
  encryptCredential,
  loadCredentialKey,
  maskAuthConfig,
} from "../crypto/credentials";
import { auditLog } from "../audit/log";
import type { Database } from "../db/client";
import { evalRounds, projects, searchSources } from "@queryjudge/core/db/schema";
import { jsonColumn } from "../judging/json";
import { requireAuth, requireRole } from "../middleware/auth";
import { demoGuard } from "../middleware/demo-guard";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor, services } from "../runtime/context";
import type { CoreConfig } from "../runtime/services";

type Db = Database;
type SearchSource = typeof searchSources.$inferSelect;

// ---------------------------------------------------------------------------
// fetch injection
// ---------------------------------------------------------------------------

// The connection-test endpoint fetches through this module-level indirection
// so tests can stub the network (same stub style as connector.test.ts, which
// passes a fetchFn explicitly; here the route owns the call site, so the
// seam is a replaceable module binding). Production keeps the global fetch.
let fetchImpl: typeof fetch = fetch;

/** Test-only seam: replaces the fetch used by the connection-test endpoint.
 *  Pass null to restore the global fetch. */
export function setSearchFetchImpl(impl: typeof fetch | null): void {
  fetchImpl = impl ?? fetch;
}

// ---------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Confirms the project belongs to the caller's tenant; cross-tenant ids
 * are indistinguishable from missing rows (404), matching queries.ts. */
async function findOwningProject(
  db: Db,
  id: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0;
}

async function findSource(
  db: Db,
  sid: string,
  projectId: string,
): Promise<SearchSource | null> {
  const rows = await db
    .select()
    .from(searchSources)
    .where(
      and(eq(searchSources.id, sid), eq(searchSources.projectId, projectId)),
    )
    .limit(1);
  return rows[0] ?? null;
}

interface StoredAuth {
  type: string;
  name: string;
  value: string;
}

/** Parses the stored auth_config JSON defensively; anything unexpected
 * degrades to type 'none' (which carries no secret). */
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

/** Serializes a row for API responses. auth_config is ALWAYS masked — the
 * plaintext (or even the ciphertext) value never leaves the worker. */
function serialize(row: SearchSource) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    endpoint: row.endpoint,
    auth_config: maskAuthConfig(parseStoredAuth(row.authConfig)),
    request_tpl: jsonColumn(row.requestTpl),
    response_map: jsonColumn(row.responseMap),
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

// ---------------------------------------------------------------------------
// validation
// ---------------------------------------------------------------------------

const authConfigSchema = z
  .object({
    type: z.enum(["none", "header", "query"]),
    name: z.string().max(200).default(""),
    value: z.string().max(2000).default(""),
  })
  .strict();

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    type: z.enum(["generic", "elasticsearch", "solr"]),
    endpoint: z.string().trim().min(1).max(2000),
    auth_config: authConfigSchema,
    request_tpl: requestTplSchema,
    response_map: responseMapSchema,
  })
  .strict();

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    type: z.enum(["generic", "elasticsearch", "solr"]).optional(),
    endpoint: z.string().trim().min(1).max(2000).optional(),
    auth_config: authConfigSchema.optional(),
    request_tpl: requestTplSchema.optional(),
    response_map: responseMapSchema.optional(),
  })
  .strict();

const testSchema = z
  .object({
    query_text: z.string().trim().min(1).max(1000),
  })
  .strict();

/** Builds the stored auth_config for a create/patch. Returns:
 *  - `{ auth }` on success (value encrypted for header/query)
 *  - `{ error: "invalid_auth_config" }` when name/value are required but blank
 *  - `{ error: "encryption_not_configured" }` when encryption is needed but
 *    no usable CREDENTIAL_KEY exists
 * `previous` is the currently stored auth (PATCH keep-old-value path). */
async function buildStoredAuth(
  config: CoreConfig,
  input: { type: "none" | "header" | "query"; name: string; value: string },
  previous: StoredAuth | null,
): Promise<{ auth: StoredAuth } | { error: string }> {
  if (input.type === "none") {
    return { auth: { type: "none", name: "", value: "" } };
  }
  const name = input.name.trim();
  if (name === "") {
    return { error: "invalid_auth_config" };
  }
  if (input.value === "") {
    // PATCH keep-old path: only meaningful when a secret is already stored.
    if (previous !== null && previous.value !== "") {
      return { auth: { type: input.type, name, value: previous.value } };
    }
    return { error: "invalid_auth_config" };
  }
  const key = await credentialKey(config);
  if (!key) {
    return { error: "encryption_not_configured" };
  }
  return {
    auth: { type: input.type, name, value: await encryptCredential(key, input.value) },
  };
}

// ---------------------------------------------------------------------------
// routes (mounted at /api/projects/:id/search-sources)
// ---------------------------------------------------------------------------

/** GET / — list the project's sources (auth_config masked). */
app.get("/", requireRole("tenant_admin", "project_manager"), async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }

  const rows = await db
    .select()
    .from(searchSources)
    .where(eq(searchSources.projectId, projectId))
    .orderBy(asc(searchSources.createdAt), asc(searchSources.id));
  return c.json({ items: rows.map(serialize) });
});

/** POST / — create a source. auth.value arrives in plaintext and is
 *  encrypted before storage; the response is masked. */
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
    const built = await buildStoredAuth(
      services(c).config,
      body.auth_config,
      null,
    );
    if ("error" in built) {
      return c.json(
        { error: built.error },
        built.error === "encryption_not_configured" ? 503 : 400,
      );
    }

    const now = new Date();
    const row: SearchSource = {
      id: crypto.randomUUID(),
      projectId,
      name: body.name,
      type: body.type,
      endpoint: body.endpoint,
      authConfig: JSON.stringify(built.auth),
      requestTpl: JSON.stringify(body.request_tpl),
      responseMap: JSON.stringify(body.response_map),
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(searchSources).values(row);
    // Audit metadata only — never the auth_config (credential material).
    await auditLog(db, {
      tenantId,
      projectId,
      userId: c.get("session").userId,
      action: "search_source.create",
      entity: "search_source",
      entityId: row.id,
      detail: { name: row.name, type: row.type },
    });
    return c.json(serialize(row), 201);
  },
);

/** PATCH /:sid — partial update. auth.value omitted/empty keeps the stored
 *  ciphertext; a provided value is re-encrypted. */
app.patch(
  "/:sid",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  zValidator("json", patchSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const sid = c.req.param("sid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }
    const row = await findSource(db, sid, projectId);
    if (!row) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = c.req.valid("json");
    if (Object.keys(body).length === 0) {
      return c.json({ error: "invalid_request" }, 400);
    }

    const patch: Partial<SearchSource> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.type !== undefined) patch.type = body.type;
    if (body.endpoint !== undefined) patch.endpoint = body.endpoint;
    if (body.request_tpl !== undefined) {
      patch.requestTpl = JSON.stringify(body.request_tpl);
    }
    if (body.response_map !== undefined) {
      patch.responseMap = JSON.stringify(body.response_map);
    }
    if (body.auth_config !== undefined) {
      const built = await buildStoredAuth(
        services(c).config,
        body.auth_config,
        parseStoredAuth(row.authConfig),
      );
      if ("error" in built) {
        return c.json(
          { error: built.error },
          built.error === "encryption_not_configured" ? 503 : 400,
        );
      }
      patch.authConfig = JSON.stringify(built.auth);
    }

    await db.update(searchSources).set(patch).where(eq(searchSources.id, sid));
    const updated = await findSource(db, sid, projectId);
    // Audit metadata only — field NAMES may include auth_config, values never.
    await auditLog(db, {
      tenantId,
      projectId,
      userId: c.get("session").userId,
      action: "search_source.update",
      entity: "search_source",
      entityId: sid,
      detail: {
        name: updated!.name,
        type: updated!.type,
        fields: Object.keys(body),
      },
    });
    return c.json(serialize(updated!));
  },
);

/** DELETE /:sid — 409 source_in_use while any eval round references it. */
app.delete("/:sid", requireRole("tenant_admin", "project_manager"), demoGuard, async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const sid = c.req.param("sid") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }
  const existing = await findSource(db, sid, projectId);
  if (!existing) {
    return c.json({ error: "not_found" }, 404);
  }

  const refs = await db
    .select({ id: evalRounds.id })
    .from(evalRounds)
    .where(eq(evalRounds.searchSourceId, sid))
    .limit(1);
  if (refs.length > 0) {
    return c.json({ error: "source_in_use" }, 409);
  }

  await db.delete(searchSources).where(eq(searchSources.id, sid));
  await auditLog(db, {
    tenantId,
    projectId,
    userId: c.get("session").userId,
    action: "search_source.delete",
    entity: "search_source",
    entityId: sid,
    detail: { name: existing.name, type: existing.type },
  });
  return c.body(null, 204);
});

/** POST /:sid/test — body `{ query_text }`. Decrypts the stored credential
 *  in memory, runs one live fetch through the Task 3 connector (10s timeout)
 *  and reports the outcome. Both outcomes return HTTP 200: `{ ok: true,
 *  count, sample: first 3 products }` or `{ ok: false, error: { code,
 *  message } }`. Connector error messages are already credential-sanitized
 *  and are passed through unmodified. */
app.post(
  "/:sid/test",
  requireRole("tenant_admin", "project_manager"),
  demoGuard,
  zValidator("json", testSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const sid = c.req.param("sid") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }
    const row = await findSource(db, sid, projectId);
    if (!row) {
      return c.json({ error: "not_found" }, 404);
    }

    const { query_text } = c.req.valid("json");
    const stored = parseStoredAuth(row.authConfig);
    const authType =
      stored.type === "header" || stored.type === "query"
        ? stored.type
        : "none";

    let secret = "";
    if (authType !== "none") {
      const key = await credentialKey(services(c).config);
      if (!key) {
        return c.json({ error: "encryption_not_configured" }, 503);
      }
      try {
        secret = await decryptCredential(key, stored.value);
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

    try {
      const products = await fetchProducts(fetchImpl, {
        endpoint: row.endpoint,
        auth: { type: authType, name: stored.name, value: secret },
        requestTpl: jsonColumn(row.requestTpl),
        responseMap: jsonColumn(row.responseMap),
        queryText: query_text,
        topN: 20,
      });
      return c.json({
        ok: true,
        count: products.length,
        sample: products.slice(0, 3),
      });
    } catch (error) {
      if (error instanceof ConnectorError) {
        // message is already credential-sanitized by the connector — pass
        // it through without further processing.
        return c.json(
          { ok: false, error: { code: error.code, message: error.message } },
          200,
        );
      }
      throw error;
    }
  },
);

// ---------------------------------------------------------------------------
// templates (mounted separately at /api/search-source-templates)
// ---------------------------------------------------------------------------

/** GET / — the three preset templates. Any authenticated role may read
 *  them (the frontend uses them to pre-fill the create form). */
export const templatesApp = new Hono<TenantAppEnv>();
templatesApp.use("*", requireAuth, tenantScope);
templatesApp.get("/", (c) => c.json({ templates: SEARCH_SOURCE_PRESETS }));

export default app;
