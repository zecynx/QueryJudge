/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";

function sessionCookieOf(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).not.toBeNull();
  return setCookie!.split(";")[0];
}

function postAuth(path: string, body: unknown): Promise<Response> {
  return SELF.fetch(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("setup status", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("returns needsSetup true while the users table is empty", async () => {
    const res = await SELF.fetch(`${BASE}/api/setup/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ needsSetup: true });
  });
});

describe("auth routes", () => {
  let cookie: string;

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const res = await postAuth("/register", {
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
    });
    expect(res.status).toBe(200);
    cookie = sessionCookieOf(res);
  });

  it("full flow: register → me → logout → me(401) → login → me", async () => {
    // Session cookie from bootstrap registration.
    const me1 = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { cookie },
    });
    expect(me1.status).toBe(200);
    expect(await me1.json()).toEqual({
      user: {
        id: expect.any(String),
        email: "admin@example.com",
        name: "Admin",
        roles: ["tenant_admin"],
      },
    });

    const logout = await SELF.fetch(`${BASE}/api/auth/logout`, {
      method: "POST",
      headers: { cookie },
    });
    expect(logout.status).toBe(200);

    const me2 = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { cookie },
    });
    expect(me2.status).toBe(401);
    expect(await me2.json()).toEqual({ error: "unauthorized" });

    const login = await postAuth("/login", {
      email: "admin@example.com",
      password: "password123",
    });
    expect(login.status).toBe(200);
    const loginBody = (await login.json()) as {
      user: { email: string; name: string };
    };
    expect(loginBody.user).toMatchObject({
      email: "admin@example.com",
      name: "Admin",
    });
    const cookie2 = sessionCookieOf(login);

    const me3 = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { cookie: cookie2 },
    });
    expect(me3.status).toBe(200);
  });

  it("returns needsSetup false once a user exists", async () => {
    const res = await SELF.fetch(`${BASE}/api/setup/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ needsSetup: false });
  });

  it("sets the session cookie with the required attributes", async () => {
    const res = await postAuth("/login", {
      email: "admin@example.com",
      password: "password123",
    });
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain("re_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Max-Age=604800");
  });

  it("refreshes the cookie only when a throttled session renewal succeeds", async () => {
    const login = await postAuth("/login", {
      email: "admin@example.com",
      password: "password123",
    });
    expect(login.status).toBe(200);
    const cookie = sessionCookieOf(login);
    const token = cookie.split("=")[1];
    const key = `sess:${token}`;

    const fresh = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { cookie },
    });
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get("set-cookie")).toBeNull();

    const stored = JSON.parse((await env.SESSIONS.get(key))!) as {
      userId: string;
      tenantId: string;
      lastRenewedAt?: number;
    };
    stored.lastRenewedAt = Date.now() - 3_600_001;
    await env.SESSIONS.put(key, JSON.stringify(stored), { expirationTtl: 604800 });

    const renewed = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { cookie },
    });
    expect(renewed.status).toBe(200);
    expect(renewed.headers.get("set-cookie")).toContain(`${cookie};`);
    expect(renewed.headers.get("set-cookie")).toContain("Max-Age=604800");
  });

  it("rejects a second registration with 403 registration_closed", async () => {
    const res = await postAuth("/register", {
      email: "other@example.com",
      name: "Other",
      password: "password123",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "registration_closed" });
  });

  it("returns 401 invalid_credentials for a wrong password", async () => {
    const res = await postAuth("/login", {
      email: "admin@example.com",
      password: "wrong-password",
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid_credentials" });
  });

  it("returns 401 invalid_credentials for an unknown email", async () => {
    const res = await postAuth("/login", {
      email: "nobody@example.com",
      password: "password123",
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid_credentials" });
  });

  it("returns 401 unauthorized when no cookie is provided", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/me`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 401 unauthorized for an unknown token", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { cookie: "re_session=0".repeat(32).slice(0, 65) },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 401 unauthorized for a corrupt session value (never 500)", async () => {
    const token = "ab".repeat(32);
    await env.SESSIONS.put(`sess:${token}`, "{not valid json");
    const res = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { cookie: `re_session=${token}` },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });
});
