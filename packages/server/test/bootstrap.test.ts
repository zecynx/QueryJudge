import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database, SessionStore } from "@queryjudge/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig, type ServerConfig } from "../src/config";
import {
  startServer,
  type DatabaseOpener,
  type RunningServer,
} from "../src/runtime/bootstrap";

const MIGRATIONS = join(import.meta.dirname, "../../core/drizzle");
const INDEX_HTML = '<!doctype html><html><body><div id="app"></div></body></html>';

const dirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function tempConfig(): ServerConfig {
  const dir = mkdtempSync(join(tmpdir(), "qj-bootstrap-"));
  dirs.push(dir);
  const staticDir = join(dir, "public");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), INDEX_HTML);
  return loadConfig({
    PORT: "0",
    HOST: "127.0.0.1",
    DATABASE_PATH: join(dir, "queryjudge.db"),
    MIGRATIONS_DIR: MIGRATIONS,
    STATIC_DIR: staticDir,
    MASTER_KEY: "test-master-key",
  });
}

function track(server: RunningServer): RunningServer {
  servers.push(server);
  return server;
}

async function register(url: string): Promise<string> {
  const res = await fetch(`${url}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "admin@example.com",
      name: "Admin",
      password: "password-123",
    }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return (setCookie as string).split(";")[0];
}

describe("startServer", () => {
  it("starts on an ephemeral port and serves health", async () => {
    const server = track(await startServer(tempConfig()));
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);

    const res = await fetch(`${server.url}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    await server.close();
    await server.close();
  });

  it("registers the first user and authenticates the session cookie", async () => {
    const server = track(await startServer(tempConfig()));
    const cookie = await register(server.url);

    const res = await fetch(`${server.url}/api/setup/status`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ needsSetup: false });
  });

  it("closes the opened database when runtime setup fails", async () => {
    const close = vi.fn(async () => {});
    const opener: DatabaseOpener = async () => ({
      db: {} as Database,
      sessions: {} as SessionStore,
      close,
    });

    await expect(
      startServer(tempConfig(), opener, () => {
        throw new Error("runtime build failed");
      }),
    ).rejects.toThrow("runtime build failed");

    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes open connections and persists data across restarts", async () => {
    const config = tempConfig();
    const first = track(await startServer(config));
    await register(first.url);

    await first.close();
    servers.pop();
    await expect(fetch(`${first.url}/api/health`)).rejects.toThrow();

    const second = track(await startServer(config));
    const res = await fetch(`${second.url}/api/setup/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ needsSetup: false });
  });
});
