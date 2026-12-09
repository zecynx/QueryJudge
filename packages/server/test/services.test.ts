import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSessionStore, ensureSessionSchema } from "../src/adapters/sessions";
import { loadConfig } from "../src/config";
import { migrateDatabase, openDatabase, type SqliteHandle } from "../src/db/sqlite";
import { buildRuntime } from "../src/runtime/services";

const MIGRATIONS = join(import.meta.dirname, "../../core/drizzle");

let dir: string;
let raw: SqliteHandle;
let db: ReturnType<typeof openDatabase>["db"];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "qj-services-"));
  const opened = openDatabase(join(dir, "queryjudge.db"));
  raw = opened.raw;
  db = opened.db;
  migrateDatabase(db, MIGRATIONS);
  ensureSessionSchema(raw);
});

afterAll(() => {
  raw?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("buildRuntime", () => {
  it("maps the server config into core config", () => {
    const runtime = buildRuntime(loadConfig({}), db, createSessionStore(raw));
    expect(runtime.services.config).toEqual({
      masterKey: "",
      credentialKey: undefined,
      demoMode: false,
      demoResetToken: undefined,
      secureCookies: true,
    });
  });

  it("passes credential key and demo mode through", () => {
    const runtime = buildRuntime(
      loadConfig({ CREDENTIAL_KEY: "credential-key", DEMO_MODE: "true" }),
      db,
      createSessionStore(raw),
    );
    expect(runtime.services.config).toEqual({
      masterKey: "",
      credentialKey: "credential-key",
      demoMode: true,
      demoResetToken: undefined,
      secureCookies: true,
    });
  });

  it("maps the cookie Secure toggle into core config", () => {
    const runtime = buildRuntime(
      loadConfig({ COOKIE_SECURE: "false" }),
      db,
      createSessionStore(raw),
    );
    expect(runtime.services.config.secureCookies).toBe(false);
  });

  it("wires in-process queues and leaves Workers AI unset", () => {
    const runtime = buildRuntime(loadConfig({}), db, createSessionStore(raw));
    expect(runtime.services.queues.searchFetch).toBeDefined();
    expect(runtime.services.queues.llmAnnotate).toBeDefined();
    expect(runtime.queues.searchFetch).toBeDefined();
    expect(runtime.queues.llmAnnotate).toBeDefined();
    expect(runtime.services.workersAi).toBeUndefined();
  });

  it("uses the injected session store", async () => {
    const runtime = buildRuntime(loadConfig({}), db, createSessionStore(raw));
    await runtime.services.sessions.put("injected-key", "value");
    expect(await runtime.services.sessions.get("injected-key")).toBe("value");
    await runtime.services.sessions.delete("injected-key");
    expect(await runtime.services.sessions.get("injected-key")).toBeNull();
  });

  it("uses PBKDF2 hashes in demo mode and argon2 otherwise", async () => {
    const demo = buildRuntime(
      loadConfig({ DEMO_MODE: "true" }),
      db,
      createSessionStore(raw),
    );
    const demoHash = await demo.services.passwords.hash("demo2026");
    expect(demoHash.startsWith("pbkdf2-sha256$1000$")).toBe(true);
    await expect(
      demo.services.passwords.verify(demoHash, "demo2026"),
    ).resolves.toBe(true);

    const prod = buildRuntime(loadConfig({}), db, createSessionStore(raw));
    const argonHash = await prod.services.passwords.hash("demo2026");
    expect(argonHash.startsWith("$argon2id$")).toBe(true);
  });
});
