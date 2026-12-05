import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tenants, users } from "@queryjudge/core/db/schema";
import { loadConfig } from "../src/config";
import { migrateDatabase, openDatabase, type SqliteHandle } from "../src/db/sqlite";
import { createHttpApp } from "../src/http/app";
import { buildRuntime } from "../src/runtime/services";

const MIGRATIONS = join(import.meta.dirname, "../../core/drizzle");
const INDEX_HTML = '<!doctype html><html><body><div id="app"></div></body></html>';
const APP_JS = 'console.log("static asset");\n';
/** Valid session cookie for an active user, used to reach routes behind
 *  core's requireAuth middleware (where unknown paths return the default 404
 *  instead of the anonymous 401). */
const SESSION_COOKIE = "re_session=test-session";

let dir: string;
let raw: SqliteHandle;
let app: ReturnType<typeof createHttpApp>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "qj-http-"));
  const staticDir = join(dir, "public");
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  writeFileSync(join(staticDir, "index.html"), INDEX_HTML);
  writeFileSync(join(staticDir, "assets", "app.js"), APP_JS);

  const opened = openDatabase(join(dir, "queryjudge.db"));
  raw = opened.raw;
  migrateDatabase(opened.db, MIGRATIONS);
  const runtime = buildRuntime(loadConfig({}), opened.db, raw);

  const tenantId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  await runtime.services.db.unitOfWork((tx) => [
    tx.insert(tenants).values({ id: tenantId, name: "Test tenant" }),
    tx.insert(users).values({
      id: userId,
      tenantId,
      email: "rater@example.com",
      name: "Rater",
      passwordHash: "not-used",
    }),
  ]);
  await runtime.services.sessions.put(
    `sess:${SESSION_COOKIE.split("=")[1]}`,
    JSON.stringify({ userId, tenantId, lastRenewedAt: Date.now() }),
  );

  app = createHttpApp({ services: runtime.services, staticDir });
});

afterAll(() => {
  raw?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("http app", () => {
  it("serves the core health endpoint", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("serves the core setup status endpoint", async () => {
    const res = await app.request("/api/setup/status");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ needsSetup: true });
  });

  it("leaves unknown authenticated API routes at core's plain 404 instead of the SPA shell", async () => {
    const res = await app.request("/api/does-not-exist", {
      headers: { cookie: SESSION_COOKIE },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("text/plain");
    const body = await res.text();
    expect(body).not.toContain('<div id="app"></div>');
  });

  it("does not turn unauthenticated API routes into the SPA shell", async () => {
    const res = await app.request("/api/does-not-exist");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).not.toContain("text/html");
    expect(await res.text()).not.toContain('<div id="app"></div>');
  });

  it("serves index.html at the site root", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="app"></div>');
  });

  it("serves built static assets with their content type", async () => {
    const res = await app.request("/assets/app.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(await res.text()).toBe(APP_JS);
  });

  it("falls back to index.html for client-side routes", async () => {
    const res = await app.request("/projects/123");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX_HTML);
  });
});
