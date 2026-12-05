/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { memberships, projects, tenants, users } from "@queryjudge/core/db/schema";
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

let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as unknown as Env);
});

describe("db schema", () => {
  it("inserts and reads back a tenant and user", async () => {
    const tenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: tenantId, name: "Acme" });

    const userId = crypto.randomUUID();
    await db.insert(users).values({
      id: userId,
      tenantId,
      email: "alice@example.com",
      name: "Alice",
      passwordHash: "hash",
    });

    const rows = await db
      .select()
      .from(users)
      .where(eq(users.email, "alice@example.com"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: userId,
      tenantId,
      email: "alice@example.com",
      name: "Alice",
      status: "active",
    });
    expect(rows[0].createdAt).toBeInstanceOf(Date);
  });

  it("enforces unique email on users", async () => {
    const tenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: tenantId, name: "Acme 2" });

    const insertUser = (email: string, name: string) =>
      db.insert(users).values({
        id: crypto.randomUUID(),
        tenantId,
        email,
        name,
        passwordHash: "hash",
      });

    await insertUser("dup@example.com", "First");
    await expect(insertUser("dup@example.com", "Second")).rejects.toThrow();
  });

  it("enforces unique (user_id, role, coalesce(project_id, '')) on memberships", async () => {
    const tenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: tenantId, name: "Acme 3" });
    const userId = crypto.randomUUID();
    await db.insert(users).values({
      id: userId,
      tenantId,
      email: "member@example.com",
      name: "Member",
      passwordHash: "hash",
    });

    const insertMembership = (
      role: "rater" | "arbitrator" | "tenant_admin" | "project_manager",
      projectId?: string,
    ) =>
      db.insert(memberships).values({
        id: crypto.randomUUID(),
        userId,
        tenantId,
        role,
        projectId,
      });

    // tenant-level role: duplicate (project_id NULL) must fail
    await insertMembership("rater");
    await expect(insertMembership("rater")).rejects.toThrow();

    // project-level role: duplicate with the same project must fail
    const projectId = crypto.randomUUID();
    await db.insert(projects).values({ id: projectId, tenantId, name: "P1" });
    await insertMembership("rater", projectId);
    await expect(insertMembership("rater", projectId)).rejects.toThrow();

    // same project but a different role is allowed
    await insertMembership("arbitrator", projectId);
    // tenant-level scope with a different role is allowed
    await insertMembership("tenant_admin");
  });

  it("applies JSON defaults on projects", async () => {
    const tenantId = crypto.randomUUID();
    await db.insert(tenants).values({ id: tenantId, name: "Acme 4" });

    const projectId = crypto.randomUUID();
    await db.insert(projects).values({ id: projectId, tenantId, name: "P" });

    const rows = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId));
    expect(rows).toHaveLength(1);
    expect(rows[0].gradingConfig).toBe('{"levels":4}');
    expect(rows[0].fingerprintFields).toBe(
      '["title","category","image_url","price"]',
    );
    expect(rows[0].dispatchConfig).toBe("{}");
    expect(rows[0].qcConfig).toBe("{}");
  });
});
