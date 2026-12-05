/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateApiToken, hashApiToken } from "@queryjudge/core/auth/api-token";
import { createSession } from "@queryjudge/core/auth/session";
import { createDb } from "../src/db/client";
import {
  apiTokens,
  auditLogs,
  memberships,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import { app } from "../src/index";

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

/** Temporarily renames api_tokens so the next Drizzle statement fails with a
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

type UserFixture = { userId: string; email: string; cookie: string };

function sessionCookieOf(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).not.toBeNull();
  return setCookie!.split(";")[0];
}

function tokensRequest(
  path: string,
  cookie: string,
  init: RequestInit = {},
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/tokens${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      cookie,
      ...(init.headers ?? {}),
    },
  });
}

/** In-process variant used for deterministic interleaving in concurrency
 * tests: unlike `SELF.fetch`, `app.request` runs every handler in this
 * isolate, so `Promise.all` actually races the awaited DB calls. */
function tokensAppRequest(
  path: string,
  cookie: string,
  init: RequestInit = {},
): Promise<Response> {
  return Promise.resolve(
    app.request(
      `${BASE}/api/tokens${path}`,
      {
        ...init,
        headers: {
          "Content-Type": "application/json",
          cookie,
          ...(init.headers ?? {}),
        },
      },
      env as Env,
    ),
  );
}

function bearerRequest(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<Response> {
  return SELF.fetch(`${BASE}/api/tokens${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
}

describe("api token management", () => {
  let tenantId: string;
  let adminUserId: string;
  let adminCookie: string;

  /** Inserts a user + tenant-level membership directly and returns its
   * session cookie (registration is closed after the bootstrap admin). */
  async function makeUser(
    role: MembershipRole,
    opts: { tenantId?: string } = {},
  ): Promise<UserFixture> {
    const tid = opts.tenantId ?? tenantId;
    const userId = crypto.randomUUID();
    const email = `${userId}@example.com`;
    await db.insert(users).values({
      id: userId,
      tenantId: tid,
      email,
      name: email,
      passwordHash: "unused",
    });
    await db.insert(memberships).values({
      id: crypto.randomUUID(),
      userId,
      tenantId: tid,
      role,
    });
    const token = await createSession(env.SESSIONS, { userId, tenantId: tid });
    return { userId, email, cookie: `re_session=${token}` };
  }

  /** Seeds a token row directly with a deterministic createdAt, bypassing
   * the management API (whose created_at has second granularity). */
  async function seedToken(
    userId: string,
    name: string,
    createdAt: Date,
  ): Promise<{ id: string; token: string; prefix: string }> {
    const { token, prefix } = generateApiToken();
    const id = crypto.randomUUID();
    await db.insert(apiTokens).values({
      id,
      tenantId,
      userId,
      name,
      tokenHash: await hashApiToken(token),
      prefix,
      createdAt,
    });
    return { id, token, prefix };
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

    const rows = await db
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    adminUserId = rows[0].id;
    tenantId = rows[0].tenantId;
  });

  it("creates a token, returns the plaintext exactly once, and stores only its hash", async () => {
    const res = await tokensRequest("", adminCookie, {
      method: "POST",
      body: JSON.stringify({ name: "CI token" }),
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = (await res.json()) as {
      id: string;
      name: string;
      prefix: string;
      token: string;
      createdAt: string;
    };
    expect(body.name).toBe("CI token");
    expect(body.token).toHaveLength(67);
    expect(body.token.startsWith("qj_")).toBe(true);
    expect(body.prefix).toHaveLength(10);
    expect(body.prefix).toBe(body.token.slice(0, 10));
    expect(body.createdAt).toEqual(expect.any(String));

    const rows = await db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.id, body.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(adminUserId);
    expect(rows[0].tenantId).toBe(tenantId);
    expect(rows[0].tokenHash).toBe(await hashApiToken(body.token));
    expect(rows[0].tokenHash).not.toBe(body.token);
  });

  it("rejects empty and over-long names with the global invalid_params envelope", async () => {
    for (const body of [{}, { name: "" }, { name: "x".repeat(65) }]) {
      const res = await tokensRequest("", adminCookie, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(res.status, JSON.stringify(body)).toBe(400);
      const json = (await res.json()) as { error: string; issues: unknown[] };
      expect(json.error).toBe("invalid_params");
      expect(Array.isArray(json.issues)).toBe(true);
    }
  });

  it("enforces the 20 active-token limit, ignoring revoked tokens", async () => {
    const rater = await makeUser("rater");
    const ids: string[] = [];

    for (let i = 0; i < 20; i++) {
      const res = await tokensRequest("", rater.cookie, {
        method: "POST",
        body: JSON.stringify({ name: `token-${i}` }),
      });
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { id: string }).id);
    }

    const over = await tokensRequest("", rater.cookie, {
      method: "POST",
      body: JSON.stringify({ name: "token-21" }),
    });
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual({ error: "token_limit_reached" });

    // A revoked token frees a slot.
    const revoke = await tokensRequest(`/${ids[0]}`, rater.cookie, {
      method: "DELETE",
    });
    expect(revoke.status).toBe(200);

    const afterRevoke = await tokensRequest("", rater.cookie, {
      method: "POST",
      body: JSON.stringify({ name: "token-21b" }),
    });
    expect(afterRevoke.status).toBe(201);
  });

  it("never exceeds the active-token cap under concurrent creates", async () => {
    const rater = await makeUser("rater");
    for (let i = 0; i < 19; i++) {
      await seedToken(rater.userId, `seed-${i}`, new Date());
    }

    // One slot left: concurrent requests race for it. The conditional insert
    // makes exactly one win; the rest must be 409, never a 21st active row.
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        tokensAppRequest("", rater.cookie, {
          method: "POST",
          body: JSON.stringify({ name: `race-${i}` }),
        }),
      ),
    );

    const statuses = responses.map((res) => res.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(5);
    for (const res of responses) {
      if (res.status === 409) {
        expect(await res.json()).toEqual({ error: "token_limit_reached" });
      }
    }

    const active = await db
      .select({ id: apiTokens.id })
      .from(apiTokens)
      .where(
        and(
          eq(apiTokens.userId, rater.userId),
          isNull(apiTokens.revokedAt),
        ),
      );
    expect(active).toHaveLength(20);
  });

  it("lists own tokens newest-first without secrets; ?all=1 is tenant-admin only", async () => {
    const raterA = await makeUser("rater");
    const raterB = await makeUser("rater");

    // created_at is stored with second granularity; anchor at a whole second
    // and space fixtures widely so ordering is deterministic.
    const base = Math.floor(Date.now() / 1000) * 1000;
    const older = await seedToken(raterA.userId, "a-older", new Date(base - 30_000));
    const newer = await seedToken(raterA.userId, "a-newer", new Date(base - 10_000));
    const middle = await seedToken(raterA.userId, "a-middle", new Date(base - 20_000));
    const other = await seedToken(raterB.userId, "b-token", new Date(base - 5_000));
    await seedToken(adminUserId, "admin-token", new Date(base - 1_000));

    const own = await tokensRequest("", raterA.cookie);
    expect(own.status).toBe(200);
    const ownBody = (await own.json()) as {
      tokens: Array<Record<string, unknown>>;
    };
    expect(ownBody.tokens.map((t) => t.id)).toEqual([
      newer.id,
      middle.id,
      older.id,
    ]);
    for (const row of ownBody.tokens) {
      expect(row).not.toHaveProperty("token");
      expect(row).not.toHaveProperty("tokenHash");
      expect(row).not.toHaveProperty("userEmail");
      expect(Object.keys(row).sort()).toEqual([
        "createdAt",
        "id",
        "lastUsedAt",
        "name",
        "prefix",
        "revokedAt",
      ]);
    }

    // A non-admin's ?all=1 is ignored: still only their own tokens.
    const raterAll = await tokensRequest("?all=1", raterA.cookie);
    expect(raterAll.status).toBe(200);
    const raterAllBody = (await raterAll.json()) as {
      tokens: Array<Record<string, unknown>>;
    };
    expect(raterAllBody.tokens.map((t) => t.id)).toEqual([
      newer.id,
      middle.id,
      older.id,
    ]);

    // The tenant admin sees every tenant token, with the owner's email.
    const adminAll = await tokensRequest("?all=1", adminCookie);
    expect(adminAll.status).toBe(200);
    const adminAllBody = (await adminAll.json()) as {
      tokens: Array<Record<string, unknown>>;
    };
    const otherRow = adminAllBody.tokens.find((t) => t.id === other.id);
    expect(otherRow).toMatchObject({
      name: "b-token",
      prefix: other.prefix,
      userEmail: raterB.email,
    });
    expect(adminAllBody.tokens.every((t) => typeof t.userEmail === "string")).toBe(
      true,
    );
    for (const row of adminAllBody.tokens) {
      expect(row).not.toHaveProperty("token");
      expect(row).not.toHaveProperty("tokenHash");
    }
  });

  it("deletes own tokens idempotently; non-admins cannot delete another user's token", async () => {
    const raterA = await makeUser("rater");
    const raterB = await makeUser("rater");
    const own = await seedToken(raterA.userId, "a-own", new Date());
    const theirs = await seedToken(raterB.userId, "b-theirs", new Date());

    const first = await tokensRequest(`/${own.id}`, raterA.cookie, {
      method: "DELETE",
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    const revoked = (
      await db.select().from(apiTokens).where(eq(apiTokens.id, own.id))
    )[0];
    expect(revoked.revokedAt).toBeInstanceOf(Date);

    // Second delete is idempotent: 200, and revokedAt does not move.
    const second = await tokensRequest(`/${own.id}`, raterA.cookie, {
      method: "DELETE",
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true });
    const stillRevoked = (
      await db.select().from(apiTokens).where(eq(apiTokens.id, own.id))
    )[0];
    expect(stillRevoked.revokedAt!.getTime()).toBe(revoked.revokedAt!.getTime());

    // Another rater's token is indistinguishable from a missing row.
    const denied = await tokensRequest(`/${theirs.id}`, raterA.cookie, {
      method: "DELETE",
    });
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual({ error: "not_found" });
    const untouched = (
      await db.select().from(apiTokens).where(eq(apiTokens.id, theirs.id))
    )[0];
    expect(untouched.revokedAt).toBeNull();

    // A tenant admin may revoke another user's token.
    const adminDelete = await tokensRequest(`/${theirs.id}`, adminCookie, {
      method: "DELETE",
    });
    expect(adminDelete.status).toBe(200);
    expect(await adminDelete.json()).toEqual({ ok: true });
    const adminRevoked = (
      await db.select().from(apiTokens).where(eq(apiTokens.id, theirs.id))
    )[0];
    expect(adminRevoked.revokedAt).toBeInstanceOf(Date);

    const missing = await tokensRequest(`/${crypto.randomUUID()}`, adminCookie, {
      method: "DELETE",
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
  });

  it("audits and transitions exactly once under concurrent deletes", async () => {
    const rater = await makeUser("rater");
    const seeded = await seedToken(rater.userId, "race-revoke", new Date());

    const responses = await Promise.all([
      tokensAppRequest(`/${seeded.id}`, rater.cookie, { method: "DELETE" }),
      tokensAppRequest(`/${seeded.id}`, rater.cookie, { method: "DELETE" }),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }

    const rows = await db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.id, seeded.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].revokedAt).toBeInstanceOf(Date);

    // Only the request that actually performed the NULL → revoked
    // transition may write the audit row.
    const audits = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.entityId, seeded.id),
          eq(auditLogs.action, "token.revoke"),
        ),
      );
    expect(audits).toHaveLength(1);
  });

  it("denies management endpoints to Bearer credentials with session_required", async () => {
    const user = await makeUser("rater");
    const seeded = await seedToken(user.userId, "bearer-own", new Date());

    const post = await bearerRequest("", seeded.token, {
      method: "POST",
      body: JSON.stringify({ name: "from-bearer" }),
    });
    expect(post.status).toBe(403);
    expect(await post.json()).toEqual({ error: "session_required" });

    const get = await bearerRequest("", seeded.token);
    expect(get.status).toBe(403);
    expect(await get.json()).toEqual({ error: "session_required" });

    const del = await bearerRequest(`/${seeded.id}`, seeded.token, {
      method: "DELETE",
    });
    expect(del.status).toBe(403);
    expect(await del.json()).toEqual({ error: "session_required" });

    // The token itself remains usable elsewhere and was not revoked.
    const rows = await db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.id, seeded.id));
    expect(rows[0].revokedAt).toBeNull();
  });

  it("supports the full token lifecycle: create, authenticate, revoke, reject", async () => {
    const rater = await makeUser("rater");

    const created = await tokensRequest("", rater.cookie, {
      method: "POST",
      body: JSON.stringify({ name: "lifecycle" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      id: string;
      token: string;
    };

    const authed = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { authorization: `Bearer ${createdBody.token}` },
    });
    expect(authed.status).toBe(200);
    expect(await authed.json()).toMatchObject({
      user: { id: rater.userId, email: rater.email },
    });

    const revoked = await tokensRequest(`/${createdBody.id}`, rater.cookie, {
      method: "DELETE",
    });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ ok: true });

    const rejected = await SELF.fetch(`${BASE}/api/auth/me`, {
      headers: { authorization: `Bearer ${createdBody.token}` },
    });
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toEqual({ error: "unauthorized" });
  });

  it("inherits the rater role from a Bearer token on PM-only routes", async () => {
    const rater = await makeUser("rater");
    const seeded = await seedToken(rater.userId, "rater-role", new Date());

    // Role checks run before the handler, so any project id reaches the gate.
    const res = await SELF.fetch(
      `${BASE}/api/projects/${crypto.randomUUID()}/rounds`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: `Bearer ${seeded.token}`,
        },
        body: JSON.stringify({ name: "forbidden round" }),
      },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("does not log plaintext tokens or their hashes when the create insert fails", async () => {
    const rater = await makeUser("rater");

    // Pin token randomness so the exact plaintext (and therefore its hash) is
    // known even though the failing response never returns it.
    const expectedToken = `qj_${"ab".repeat(32)}`;
    const expectedHash = await hashApiToken(expectedToken);

    const logged: unknown[][] = [];
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    const randomSpy = vi.spyOn(crypto, "getRandomValues").mockImplementation(
      ((array: ArrayBufferView | null) => {
        if (array) {
          new Uint8Array(
            array.buffer,
            array.byteOffset,
            array.byteLength,
          ).fill(0xab);
        }
        return array;
      }) as typeof crypto.getRandomValues,
    );

    let res: Response | undefined;
    try {
      res = await withoutApiTokensTable(() =>
        tokensRequest("", rater.cookie, {
          method: "POST",
          body: JSON.stringify({ name: "insert-fails" }),
        }),
      );
    } finally {
      randomSpy.mockRestore();
      errorSpy.mockRestore();
    }

    expect(res?.status).toBe(500);
    expect(logged.length).toBeGreaterThan(0);
    const output = loggedText(logged);
    expect(output).toContain("Failed query");
    expect(output).not.toContain(expectedToken);
    expect(output).not.toContain(expectedHash);
  });

  it("audits create and revoke without leaking the plaintext or hash", async () => {
    const rater = await makeUser("rater");

    const created = await tokensRequest("", rater.cookie, {
      method: "POST",
      body: JSON.stringify({ name: "audited" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      id: string;
      token: string;
      prefix: string;
    };

    const revoked = await tokensRequest(`/${createdBody.id}`, rater.cookie, {
      method: "DELETE",
    });
    expect(revoked.status).toBe(200);

    const auditRows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, tenantId),
          eq(auditLogs.entityId, createdBody.id),
        ),
      );
    expect(auditRows.map((r) => r.action).sort()).toEqual([
      "token.create",
      "token.revoke",
    ]);

    for (const row of auditRows) {
      expect(row.entity).toBe("api_token");
      expect(row.userId).toBe(rater.userId);
      const detail = JSON.parse(row.detail!) as Record<string, unknown>;
      expect(Object.keys(detail).sort()).toEqual(["name", "prefix"]);
      expect(detail.name).toBe("audited");
      expect(detail.prefix).toBe(createdBody.prefix);
      expect(row.detail).not.toContain(createdBody.token);
    }
  });
});
