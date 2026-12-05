/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateApiToken, hashApiToken } from "@queryjudge/core/auth/api-token";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb } from "../src/db/client";
import {
  apiTokens,
  memberships,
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

const db = createDb(env as unknown as Env);

/** Serializes captured console.error arguments deeply enough to include
 * Error messages, enumerable props (DrizzleQueryError.params), and causes. */
function describeLogged(value: unknown, seen = new Set<unknown>()): string {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (value instanceof Error) {
    const props = Object.keys(value).map(
      (key) =>
        `${key}=${describeLogged(
          (value as unknown as Record<string, unknown>)[key],
          seen,
        )}`,
    );
    return [
      value.name,
      value.message,
      ...props,
      `cause=${describeLogged(value.cause, seen)}`,
    ].join(" ");
  }
  return Object.keys(value as Record<string, unknown>)
    .map(
      (key) =>
        `${key}=${describeLogged(
          (value as Record<string, unknown>)[key],
          seen,
        )}`,
    )
    .join(" ");
}

function loggedText(calls: unknown[][]): string {
  return calls
    .map((args) => args.map((arg) => describeLogged(arg)).join(" "))
    .join("\n");
}

/** Temporarily renames api_tokens so the Bearer lookup fails with a
 * DrizzleQueryError whose params carry the bound token hash. */
async function withoutApiTokensTable<T>(fn: () => Promise<T>): Promise<T> {
  await env.DB.prepare(
    'ALTER TABLE "api_tokens" RENAME TO "api_tokens_failure_injection"',
  ).run();
  try {
    return await fn();
  } finally {
    await env.DB.prepare(
      'ALTER TABLE "api_tokens_failure_injection" RENAME TO "api_tokens"',
    ).run();
  }
}

async function seedUser(opts?: {
  role?: MembershipRole;
  status?: "active" | "disabled";
}): Promise<{ tenantId: string; userId: string; email: string }> {
  const tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Token Tenant" });
  const userId = crypto.randomUUID();
  const email = `${userId}@example.com`;
  await db.insert(users).values({
    id: userId,
    tenantId,
    email,
    name: "Token User",
    passwordHash: "unused",
    status: opts?.status ?? "active",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId,
    role: opts?.role ?? "tenant_admin",
  });
  return { tenantId, userId, email };
}

async function seedToken(
  tenantId: string,
  userId: string,
  opts?: { revokedAt?: Date; lastUsedAt?: Date },
): Promise<{ token: string; tokenId: string }> {
  const { token, prefix } = generateApiToken();
  const tokenId = crypto.randomUUID();
  await db.insert(apiTokens).values({
    id: tokenId,
    tenantId,
    userId,
    name: "Test token",
    tokenHash: await hashApiToken(token),
    prefix,
    revokedAt: opts?.revokedAt ?? null,
    lastUsedAt: opts?.lastUsedAt ?? null,
  });
  return { token, tokenId };
}

function me(headers: Record<string, string>): Promise<Response> {
  return SELF.fetch(`${BASE}/api/auth/me`, { headers });
}

async function readToken(tokenId: string) {
  const rows = await db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.id, tokenId))
    .limit(1);
  expect(rows).toHaveLength(1);
  return rows[0];
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("api token auth", () => {
  it("authenticates a valid Bearer token with the same identity as the session path", async () => {
    const { tenantId, userId, email } = await seedUser();
    const { token } = await seedToken(tenantId, userId);

    const sessionToken = await createSession(env.SESSIONS, {
      userId,
      tenantId,
    });
    const sessionRes = await me({ cookie: `re_session=${sessionToken}` });
    expect(sessionRes.status).toBe(200);

    const tokenRes = await me({ authorization: `Bearer ${token}` });
    expect(tokenRes.status).toBe(200);
    const sessionBody = await sessionRes.json();
    const tokenBody = await tokenRes.json();
    expect(tokenBody).toEqual(sessionBody);
    expect(tokenBody).toEqual({
      user: {
        id: userId,
        email,
        name: "Token User",
        roles: ["tenant_admin"],
      },
    });
  });

  it("rejects unknown and revoked tokens", async () => {
    const { tenantId, userId } = await seedUser();
    const unknown = generateApiToken();
    const unknownRes = await me({ authorization: `Bearer ${unknown.token}` });
    expect(unknownRes.status).toBe(401);
    expect(await unknownRes.json()).toEqual({ error: "unauthorized" });

    const revoked = await seedToken(tenantId, userId, {
      revokedAt: new Date(),
    });
    const revokedRes = await me({ authorization: `Bearer ${revoked.token}` });
    expect(revokedRes.status).toBe(401);
    expect(await revokedRes.json()).toEqual({ error: "unauthorized" });
  });

  it("rejects a token whose user is disabled", async () => {
    const { tenantId, userId } = await seedUser({ status: "disabled" });
    const { token } = await seedToken(tenantId, userId);

    const res = await me({ authorization: `Bearer ${token}` });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("rejects malformed authorization headers with 401, never 500", async () => {
    for (const authorization of [
      "Bearer",
      "Bearer abc",
      "Token qj_x",
      "Bearer qj_not-a-real-token",
    ]) {
      const res = await me({ authorization });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("prefers a Bearer token identity over a session cookie", async () => {
    const userA = await seedUser();
    const userB = await seedUser();
    const { token } = await seedToken(userB.tenantId, userB.userId);
    const sessionToken = await createSession(env.SESSIONS, {
      userId: userA.userId,
      tenantId: userA.tenantId,
    });

    const res = await me({
      cookie: `re_session=${sessionToken}`,
      authorization: `Bearer ${token}`,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      user: { id: userB.userId, email: userB.email },
    });
  });

  it("throttles last_used_at updates to at most once per hour", async () => {
    const { tenantId, userId } = await seedUser();
    const { token, tokenId } = await seedToken(tenantId, userId);

    // null → set on first use.
    expect((await readToken(tokenId)).lastUsedAt).toBeNull();
    expect((await me({ authorization: `Bearer ${token}` })).status).toBe(200);
    const afterFirstUse = await readToken(tokenId);
    expect(afterFirstUse.lastUsedAt).toBeInstanceOf(Date);

    // Older than one hour → refreshed.
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await db
      .update(apiTokens)
      .set({ lastUsedAt: twoHoursAgo })
      .where(eq(apiTokens.id, tokenId));
    expect((await me({ authorization: `Bearer ${token}` })).status).toBe(200);
    const afterStaleUse = await readToken(tokenId);
    expect(afterStaleUse.lastUsedAt!.getTime()).toBeGreaterThan(
      twoHoursAgo.getTime(),
    );

    // Within the throttle window → second request does not rewrite.
    const withinHour = new Date(Date.now() - 30 * 60 * 1000);
    await db
      .update(apiTokens)
      .set({ lastUsedAt: withinHour })
      .where(eq(apiTokens.id, tokenId));
    expect((await me({ authorization: `Bearer ${token}` })).status).toBe(200);
    const firstThrottled = await readToken(tokenId);
    expect((await me({ authorization: `Bearer ${token}` })).status).toBe(200);
    const secondThrottled = await readToken(tokenId);
    expect(secondThrottled.lastUsedAt!.getTime()).toBe(
      firstThrottled.lastUsedAt!.getTime(),
    );
  });

  it("keeps the session cookie path working without a Bearer header", async () => {
    const { tenantId, userId, email } = await seedUser();
    const sessionToken = await createSession(env.SESSIONS, {
      userId,
      tenantId,
    });

    const res = await me({ cookie: `re_session=${sessionToken}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      user: { id: userId, email },
    });
  });

  it("never logs the token or its hash when the Bearer lookup fails", async () => {
    const { tenantId, userId } = await seedUser();
    const { token } = await seedToken(tenantId, userId);
    const tokenHash = await hashApiToken(token);

    const logged: unknown[][] = [];
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });

    let res: Response | undefined;
    try {
      res = await withoutApiTokensTable(() =>
        me({ authorization: `Bearer ${token}` }),
      );
    } finally {
      errorSpy.mockRestore();
    }

    expect(res?.status).toBe(500);
    expect(logged.length).toBeGreaterThan(0);
    const output = loggedText(logged);
    expect(output).toContain("Failed query");
    expect(output).not.toContain(token);
    expect(output).not.toContain(tokenHash);
  });
});
