/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq, isNull } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb } from "../src/db/client";
import {
  memberships,
  projects,
  tenants,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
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
  let otherTenantUserId: string;
  let otherTenantProjectId: string;

  /** Inserts a user + tenant-level membership directly and returns its
   * session cookie, so we have a non-admin caller before the invite API
   * has created anyone. */
  async function makeUser(
    email: string,
    role: MembershipRole,
    projectId?: string,
  ): Promise<string> {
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
      projectId,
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

    // Registration is closed, so build a real second tenant directly for
    // cross-tenant member and project fixtures.
    const otherTenantId = crypto.randomUUID();
    otherTenantUserId = crypto.randomUUID();
    otherTenantProjectId = crypto.randomUUID();
    await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
    await db.insert(users).values({
      id: otherTenantUserId,
      tenantId: otherTenantId,
      email: "other-tenant@example.com",
      name: "Other Tenant User",
      passwordHash: "unused",
    });
    await db.insert(projects).values({
      id: otherTenantProjectId,
      tenantId: otherTenantId,
      name: "Other Tenant Project",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  it("rejects projectId for tenant_admin and project_manager invitations", async () => {
    const created = await fetchMembers("/projects", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: "privileged-invite-scope" }),
    });
    expect(created.status).toBe(201);
    const { id: projectId } = (await created.json()) as { id: string };

    for (const role of ["tenant_admin", "project_manager"]) {
      const res = await fetchMembers("/members", {
        method: "POST",
        cookie: adminCookie,
        body: JSON.stringify({
          email: `${role}@example.com`,
          name: role,
          role,
          projectId,
        }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("returns invalid_project for missing and cross-tenant invite projects", async () => {
    for (const [email, projectId] of [
      ["missing-project@example.com", crypto.randomUUID()],
      ["cross-project@example.com", otherTenantProjectId],
    ]) {
      const res = await fetchMembers("/members", {
        method: "POST",
        cookie: adminCookie,
        body: JSON.stringify({ email, name: email, role: "rater", projectId }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_project" });
    }
  });

  it("does not let a project-scoped tenant_admin administer members", async () => {
    const created = await fetchMembers("/projects", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: "scoped-admin-target" }),
    });
    expect(created.status).toBe(201);
    const { id: projectId } = (await created.json()) as { id: string };
    const scopedAdminCookie = await makeUser(
      "scoped-admin@example.com",
      "tenant_admin",
      projectId,
    );

    const res = await fetchMembers("/members", { cookie: scopedAdminCookie });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("rolls back the user when the membership insert fails", async () => {
    const db = createDb(env as Env);
    const existingMembership = await db.select({ id: memberships.id }).from(memberships).limit(1);
    const newUserId = crypto.randomUUID();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce(newUserId)
      .mockReturnValueOnce(existingMembership[0].id);

    let failed: Response;
    try {
      failed = await fetchMembers("/members", {
        method: "POST",
        cookie: adminCookie,
        body: JSON.stringify({
          email: "rollback@example.com",
          name: "Rollback",
          role: "rater",
        }),
      });
    } finally {
      vi.restoreAllMocks();
    }

    expect(failed.status).toBeGreaterThanOrEqual(400);
    const orphaned = await db.select().from(users).where(eq(users.email, "rollback@example.com"));
    expect(orphaned).toHaveLength(0);

    const retry = await fetchMembers("/members", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({
        email: "rollback@example.com",
        name: "Rollback",
        role: "rater",
      }),
    });
    expect(retry.status).toBe(201);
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

    const existingLogin = await postLogin("toggle@example.com", initialPassword);
    expect(existingLogin.status).toBe(200);
    const existingCookie = sessionCookieOf(existingLogin);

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

    const revoked = await fetchMembers("/projects", { cookie: existingCookie });
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toEqual({ error: "unauthorized" });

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

  it("returns 404 when patching or resetting a real user in another tenant", async () => {
    const patched = await fetchMembers(`/members/${otherTenantUserId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ name: "Cross Tenant Hijack" }),
    });
    expect(patched.status).toBe(404);
    expect(await patched.json()).toEqual({ error: "not_found" });

    const reset = await fetchMembers(`/members/${otherTenantUserId}/reset-password`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(reset.status).toBe(404);
    expect(await reset.json()).toEqual({ error: "not_found" });

    const db = createDb(env as Env);
    const otherUser = await db.select().from(users).where(eq(users.id, otherTenantUserId));
    expect(otherUser[0]).toMatchObject({
      name: "Other Tenant User",
      passwordHash: "unused",
    });
  });

  it("rejects disabling the sole active tenant administrator", async () => {
    const db = createDb(env as Env);
    const admin = await db.select().from(users).where(eq(users.email, "admin@example.com"));

    const res = await fetchMembers(`/members/${admin[0].id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "last_admin" });

    const stillActive = await fetchMembers("/members", { cookie: adminCookie });
    expect(stillActive.status).toBe(200);
  });

  it("allows disabling one of two active tenant admins, then blocks the last", async () => {
    await makeUser("admin2@example.com", "tenant_admin");
    const db = createDb(env as Env);
    const admin2 = await db.select().from(users).where(eq(users.email, "admin2@example.com"));
    const admin1 = await db.select().from(users).where(eq(users.email, "admin@example.com"));

    const first = await fetchMembers(`/members/${admin2[0].id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ id: admin2[0].id, status: "disabled" });

    const second = await fetchMembers(`/members/${admin1[0].id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "last_admin" });
  });

  it("concurrent disables of the last two admins leave exactly one active", async () => {
    // Reach a state with exactly two active tenant-level tenant_admins:
    // admin@example.com is currently the sole one, so add admin3, retire
    // admin@example.com, then add admin4.
    const admin3Cookie = await makeUser("admin3@example.com", "tenant_admin");
    const db = createDb(env as Env);
    const admin1 = await db.select().from(users).where(eq(users.email, "admin@example.com"));
    await makeUser("admin4@example.com", "tenant_admin");
    const admin3 = await db.select().from(users).where(eq(users.email, "admin3@example.com"));
    const admin4 = await db.select().from(users).where(eq(users.email, "admin4@example.com"));

    const retireFirst = await fetchMembers(`/members/${admin1[0].id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(retireFirst.status).toBe(200);

    const disable = (userId: string, cookie: string) =>
      fetchMembers(`/members/${userId}`, {
        method: "PATCH",
        cookie,
        body: JSON.stringify({ status: "disabled" }),
      });
    const [r1, r2] = await Promise.all([
      disable(admin3[0].id, admin3Cookie),
      disable(admin4[0].id, `re_session=${await createSession(env.SESSIONS, { userId: admin4[0].id, tenantId })}`),
    ]);
    // Exactly one disable must win. The loser is 409 when it reached the
    // guard, or 401 when the local D1 runtime serialized the winner's commit
    // before the loser's auth check; the atomic conditional UPDATE is what
    // guarantees the race can never leave zero active admins.
    const statuses = [r1.status, r2.status].sort();
    expect(statuses[0]).toBe(200);
    expect([401, 409]).toContain(statuses[1]);

    const admins = await db
      .select({ id: users.id, status: users.status })
      .from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id))
      .where(
        and(
          eq(memberships.role, "tenant_admin"),
          isNull(memberships.projectId),
          eq(users.tenantId, tenantId),
        ),
      );
    expect(admins.filter((a) => a.status === "active")).toHaveLength(1);
    expect(admins).toHaveLength(4);
  });

  it("serves the role enum to any authenticated user", async () => {
    const res = await fetchMembers("/roles/available", { cookie: raterCookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      roles: ["tenant_admin", "project_manager", "rater", "arbitrator"],
    });
  });
});
