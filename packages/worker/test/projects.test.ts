/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb } from "../src/db/client";
import { memberships, projects, tenants, users, type MembershipRole } from "@queryjudge/core/db/schema";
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

async function fetchProjects(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}/api/projects${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

describe("project CRUD with tenant scoping", () => {
  let adminCookie: string;
  let raterCookie: string;
  let otherTenantCookie: string;
  let tenantId: string;

  /** Inserts a user + tenant-level membership directly and returns its
   * session cookie (Task 7's member-invite API does not exist yet). */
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

    // A user in a different tenant, to prove id-guessing yields 404.
    const otherTenantId = crypto.randomUUID();
    const otherUserId = crypto.randomUUID();
    await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
    await db.insert(users).values({
      id: otherUserId,
      tenantId: otherTenantId,
      email: "other@example.com",
      name: "Other",
      passwordHash: "unused",
    });
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId: otherUserId,
      tenantId: otherTenantId,
      role: "tenant_admin",
    });
    const token = await createSession(env.SESSIONS, {
      userId: otherUserId,
      tenantId: otherTenantId,
    });
    otherTenantCookie = `re_session=${token}`;
  });

  it("returns 401 unauthorized without a session", async () => {
    const res = await fetchProjects("");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 403 forbidden when a rater tries to create, patch, or delete a project", async () => {
    const created = await fetchProjects("", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: "rater-target" }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const postRes = await fetchProjects("", {
      method: "POST",
      cookie: raterCookie,
      body: JSON.stringify({ name: "nope" }),
    });
    expect(postRes.status).toBe(403);
    expect(await postRes.json()).toEqual({ error: "forbidden" });

    const patchRes = await fetchProjects(`/${id}`, {
      method: "PATCH",
      cookie: raterCookie,
      body: JSON.stringify({ name: "hijacked" }),
    });
    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toEqual({ error: "forbidden" });

    const deleteRes = await fetchProjects(`/${id}`, {
      method: "DELETE",
      cookie: raterCookie,
    });
    expect(deleteRes.status).toBe(403);
    expect(await deleteRes.json()).toEqual({ error: "forbidden" });

    // The rater's attempts must have left the project untouched.
    const got = await fetchProjects(`/${id}`, { cookie: adminCookie });
    expect(got.status).toBe(200);
    expect(await got.json()).toMatchObject({ id, name: "rater-target" });

    // Clean up the fixture project.
    const deleted = await fetchProjects(`/${id}`, {
      method: "DELETE",
      cookie: adminCookie,
    });
    expect(deleted.status).toBe(204);
  });

  it("supports the full admin flow: create → list → get → patch → delete", async () => {
    const created = await fetchProjects("", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: "搜索相关性" }),
    });
    expect(created.status).toBe(201);
    const project = (await created.json()) as { id: string; name: string };
    expect(project).toMatchObject({ name: "搜索相关性" });
    expect(project.id).toEqual(expect.any(String));

    const list = await fetchProjects("", { cookie: adminCookie });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { projects: Array<{ id: string; name: string }> };
    expect(listBody.projects).toContainEqual(
      expect.objectContaining({ id: project.id, name: "搜索相关性" }),
    );

    const got = await fetchProjects(`/${project.id}`, { cookie: adminCookie });
    expect(got.status).toBe(200);
    expect(await got.json()).toMatchObject({ id: project.id, name: "搜索相关性" });

    const patched = await fetchProjects(`/${project.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: JSON.stringify({ name: "搜索相关性 v2" }),
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      id: project.id,
      name: "搜索相关性 v2",
    });

    const deleted = await fetchProjects(`/${project.id}`, {
      method: "DELETE",
      cookie: adminCookie,
    });
    expect(deleted.status).toBe(204);

    const after = await fetchProjects(`/${project.id}`, { cookie: adminCookie });
    expect(after.status).toBe(404);
    expect(await after.json()).toEqual({ error: "not_found" });
  });

  it("answers a zod-invalid body with the unified invalid_params envelope", async () => {
    // M8: zod validation failures speak the global `{ error }` shape
    // (`{ error: "invalid_params", issues }`), not `{ success: false }`.
    const res = await fetchProjects("", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: 42 }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe("invalid_params");
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it("deletes a project and its project-scoped memberships atomically", async () => {
    const created = await fetchProjects("", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: "delete-with-members" }),
    });
    expect(created.status).toBe(201);
    const { id: projectId } = (await created.json()) as { id: string };

    const db = createDb(env as Env);
    const rater = await db.select().from(users).where(eq(users.email, "rater@example.com"));
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId: rater[0].id,
      tenantId,
      role: "rater",
      projectId,
    });

    const deleted = await fetchProjects(`/${projectId}`, {
      method: "DELETE",
      cookie: adminCookie,
    });
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe("");

    const after = await fetchProjects(`/${projectId}`, { cookie: adminCookie });
    expect(after.status).toBe(404);
    const remainingMemberships = await db
      .select()
      .from(memberships)
      .where(eq(memberships.projectId, projectId));
    expect(remainingMemberships).toHaveLength(0);
  });

  it("does not let a project-scoped project_manager mutate projects", async () => {
    const created = await fetchProjects("", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: "scoped-manager-target" }),
    });
    expect(created.status).toBe(201);
    const { id: projectId } = (await created.json()) as { id: string };
    const scopedManagerCookie = await makeUser(
      "scoped-manager@example.com",
      "project_manager",
      projectId,
    );

    const res = await fetchProjects("", {
      method: "POST",
      cookie: scopedManagerCookie,
      body: JSON.stringify({ name: "tenant-wide-hijack" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("returns 404 (not 403) for a project id owned by another tenant", async () => {
    const created = await fetchProjects("", {
      method: "POST",
      cookie: adminCookie,
      body: JSON.stringify({ name: "tenant-a-secret" }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const res = await fetchProjects(`/${id}`, { cookie: otherTenantCookie });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });

    // The other tenant's list must not leak it either.
    const list = await fetchProjects("", { cookie: otherTenantCookie });
    const listBody = (await list.json()) as { projects: Array<{ id: string }> };
    expect(listBody.projects.map((p) => p.id)).not.toContain(id);
  });

  it("lists projects ordered by createdAt ascending, then id", async () => {
    const db = createDb(env as Env);
    const t1 = new Date("2026-01-01T00:00:00Z");
    const t2 = new Date("2026-01-02T00:00:00Z");
    const insert = (id: string, name: string, createdAt: Date) =>
      db.insert(projects).values({
        id,
        tenantId,
        name,
        gradingConfig: '{"levels":4}',
        fingerprintFields: '["title"]',
        dispatchConfig: "{}",
        qcConfig: "{}",
        createdAt,
      });
    // Insertion order deliberately differs from the expected read order;
    // aa/mm share t1 to pin the id tiebreak.
    await insert("zz-order-1", "order-newest", t2);
    await insert("aa-order-2", "order-oldest", t1);
    await insert("mm-order-3", "order-oldest-same-ts", t1);

    const res = await fetchProjects("", { cookie: adminCookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { projects: Array<{ id: string }> };
    const mine = body.projects
      .map((p) => p.id)
      .filter((id) => id.includes("-order-"));
    expect(mine).toEqual(["aa-order-2", "mm-order-3", "zz-order-1"]);
  });
});
