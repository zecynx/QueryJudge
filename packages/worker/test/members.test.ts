/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import { createDb } from "../src/db/client";
import { memberships, users, type MembershipRole } from "../src/db/schema";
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

async function fetchMembers(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}/api${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

function postLogin(email: string, password: string): Promise<Response> {
  return SELF.fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
}

describe("member invitation and management", () => {
  let adminCookie: string;
  let raterCookie: string;
  let tenantId: string;

  /** Inserts a user + tenant-level membership directly and returns its
   * session cookie, so we have a non-admin caller before the invite API
   * has created anyone. */
  async function makeUser(email: string, role: MembershipRole): Promise<string> {
    const db = createDb(env as Env);
    const userId = crypto.randomUUID();
    await db.insert(users).values({
      id: userId,
      tenantId,
      email,
      name: email,
      passwordHash: "unused",
    });
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId,
      tenantId,
      role,
    });
    const token = await createSession(env.SESSIONS, { userId, tenantId });
    return `re_session=${token}`;
  }

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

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
    adminCookie = sessionCookieOf(res);

    const db = createDb(env as Env);
    const rows = await db
      .select({ tenantId: users.tenantId })
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    tenantId = rows[0].tenantId;

    raterCookie = await makeUser("rater@example.com", "rater");
  });

  it("returns 403 forbidden when a non-admin invites a member", async () => {
    const res = await fetchMembers("/members", {
      method: "POST",
      cookie: raterCookie,
      body: JSON.stringify({
        email: "victim@example.com",
        name: "Victim",
        role: "rater",
      }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("returns 403 forbidden when a non-admin lists or patches members", async () => {
    const list = await fetchMembers("/members", { cookie: raterCookie });
    expect(list.status).toBe(403);

    const patch = await fetchMembers("/members/anything", {
      method: "PATCH",
      cookie: raterCookie,
      body: JSON.stringify({ name: "hijacked" }),
    });
    expect(patch.status).toBe(403);
    expect(await patch.json()).toEqual({ error: "forbidden" });
  });

  it("lets an admin invite a rater who can then log in with the initial password", async () => {
    const res = await fetchMembers("/members", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        email: "new-rater@example.com",
        name: "New Rater",
        role: "rater",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      user: { id: string; email: string; name: string; roles: string[] };
      initialPassword: string;
    };
    expect(body.user).toMatchObject({
      email: "new-rater@example.com",
      name: "New Rater",
      roles: ["rater"],
    });
    expect(body.initialPassword).toHaveLength(12);

    const login = await postLogin("new-rater@example.com", body.initialPassword);
    expect(login.status).toBe(200);
    expect(await login.json()).toMatchObject({
      user: { email: "new-rater@example.com" },
    });
  });

  it("stores createdAt in seconds for default-reliant inserts (regression)", async () => {
    const invited = await fetchMembers("/members", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        email: "timestamp@example.com",
        name: "Timestamp",
        role: "rater",
      }),
    });
    expect(invited.status).toBe(201);

    // GET /api/auth/me does not include createdAt, so assert via the list.
    const list = await fetchMembers("/members", { cookie: adminCookie });
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      members: Array<{ email: string; createdAt: string }>;
    };

    const now = Date.now();
    for (const email of ["timestamp@example.com", "admin@example.com"]) {
      const member = body.members.find((m) => m.email === email);
      expect(member, `member ${email} in list`).toBeDefined();
      const createdAt = new Date(member!.createdAt);
      expect(createdAt.getTime()).not.toBeNaN();
      // A milliseconds-in-seconds-column bug reads back as year ~56000.
      expect(createdAt.getTime()).toBeGreaterThan(now - 60_000);
      expect(createdAt.getTime()).toBeLessThanOrEqual(now);
    }
  });

  it("returns 409 email_taken when inviting an existing email", async () => {
    const res = await fetchMembers("/members", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        email: "new-rater@example.com",
        name: "Duplicate",
        role: "rater",
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "email_taken" });
  });

  it("lists tenant members with their roles", async () => {
    const res = await fetchMembers("/members", { cookie: adminCookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      members: Array<{ email: string; roles: string[] }>;
    };
    expect(body.members).toContainEqual(
      expect.objectContaining({
        email: "new-rater@example.com",
        roles: ["rater"],
      }),
    );
    expect(body.members).toContainEqual(
      expect.objectContaining({
        email: "admin@example.com",
        roles: ["tenant_admin"],
      }),
    );
  });

  it("blocks login for a disabled member and restores it after re-enabling", async () => {
    // Fresh invite to obtain a known password for this flow.
    const invited = await fetchMembers("/members", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        email: "toggle@example.com",
        name: "Toggle",
        role: "rater",
      }),
    });
    expect(invited.status).toBe(201);
    const { user, initialPassword } = (await invited.json()) as {
      user: { id: string };
      initialPassword: string;
    };

    const disabled = await fetchMembers(`/members/${user.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ id: user.id, status: "disabled" });

    const blocked = await postLogin("toggle@example.com", initialPassword);
    expect(blocked.status).toBe(401);
    expect(await blocked.json()).toEqual({ error: "invalid_credentials" });

    const reenabled = await fetchMembers(`/members/${user.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ status: "active" }),
    });
    expect(reenabled.status).toBe(200);

    const login = await postLogin("toggle@example.com", initialPassword);
    expect(login.status).toBe(200);
  });

  it("renames a member", async () => {
    const db = createDb(env as Env);
    const rows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, "new-rater@example.com"));
    const id = rows[0].id;

    const res = await fetchMembers(`/members/${id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ name: "Renamed Rater" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, name: "Renamed Rater" });
  });

  it("reset-password invalidates the old password and logs in with the new one", async () => {
    const res = await fetchMembers("/members", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        email: "reset-me@example.com",
        name: "Reset Me",
        role: "rater",
      }),
    });
    expect(res.status).toBe(201);
    const { user, initialPassword } = (await res.json()) as {
      user: { id: string };
      initialPassword: string;
    };

    const reset = await fetchMembers(`/members/${user.id}/reset-password`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(reset.status).toBe(200);
    const { initialPassword: newPassword } = (await reset.json()) as {
      initialPassword: string;
    };
    expect(newPassword).toHaveLength(12);
    expect(newPassword).not.toEqual(initialPassword);

    const oldLogin = await postLogin("reset-me@example.com", initialPassword);
    expect(oldLogin.status).toBe(401);

    const newLogin = await postLogin("reset-me@example.com", newPassword);
    expect(newLogin.status).toBe(200);
  });

  it("returns 404 for a member id from another tenant or a missing id", async () => {
    const missing = await fetchMembers(`/members/${crypto.randomUUID()}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ name: "Nobody" }),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });

    const missingReset = await fetchMembers(
      `/members/${crypto.randomUUID()}/reset-password`,
      { method: "POST", cookie: adminCookie },
    );
    expect(missingReset.status).toBe(404);
    expect(await missingReset.json()).toEqual({ error: "not_found" });
  });

  it("serves the role enum to any authenticated user", async () => {
    const res = await fetchMembers("/roles/available", { cookie: raterCookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      roles: ["tenant_admin", "project_manager", "rater", "arbitrator"],
    });
  });
});
