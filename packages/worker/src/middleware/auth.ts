import { and, eq, inArray, isNull } from "drizzle-orm";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { API_TOKEN_PREFIX, hashApiToken } from "../auth/api-token";
import {
  readSessionWithRenewal,
  type SessionData,
  type SessionReadResult,
} from "../auth/session";
import { createDb, type DrizzleDb } from "../db/client";
import {
  apiTokens,
  memberships,
  users,
  type MembershipRole,
} from "../db/schema";
import type { Env } from "../env";

export const SESSION_COOKIE = "re_session";
export const SESSION_MAX_AGE_SECONDS = 604800;
const API_TOKEN_USED_THROTTLE_MS = 60 * 60 * 1000;

export interface AuthVariables {
  session: SessionData;
  authMethod: "session" | "token";
}

export type AppEnv = {
  Bindings: Env;
  Variables: AuthVariables;
};

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

function unauthorized(c: {
  json: (body: unknown, status: number) => Response;
}): Response {
  return c.json({ error: "unauthorized" }, 401);
}

/** Shared users.active check for both credential types, so disabling a user
 * revokes sessions and API tokens identically. */
async function isActiveUser(
  db: DrizzleDb,
  userId: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, userId),
        eq(users.tenantId, tenantId),
        eq(users.status, "active"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Resolves either a `Bearer qj_…` API token (takes precedence when both
 * credentials are present) or the `re_session` cookie into a session and
 * stores it on `c.set("session", ...)`. Any failure (missing, unknown,
 * revoked, disabled user, or corrupt session) is a 401 — never a 500. */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const authorization = c.req.header("authorization");
  if (authorization && authorization.slice(0, 7).toLowerCase() === "bearer ") {
    const token = authorization.slice(7).trim();
    if (!token.startsWith(API_TOKEN_PREFIX)) {
      return unauthorized(c);
    }

    const db = createDb(c.env);
    const rows = await db
      .select({
        id: apiTokens.id,
        userId: apiTokens.userId,
        tenantId: apiTokens.tenantId,
        lastUsedAt: apiTokens.lastUsedAt,
      })
      .from(apiTokens)
      .where(
        and(
          eq(apiTokens.tokenHash, await hashApiToken(token)),
          isNull(apiTokens.revokedAt),
        ),
      )
      .limit(1);
    const tokenRow = rows[0];
    if (!tokenRow) {
      return unauthorized(c);
    }
    // Same users.active check as the session branch: see isActiveUser.
    if (!(await isActiveUser(db, tokenRow.userId, tokenRow.tenantId))) {
      return unauthorized(c);
    }

    // Throttle usage writes to one per hour (mirrors session renewal).
    const now = Date.now();
    if (
      tokenRow.lastUsedAt === null ||
      now - tokenRow.lastUsedAt.getTime() >= API_TOKEN_USED_THROTTLE_MS
    ) {
      await db
        .update(apiTokens)
        .set({ lastUsedAt: new Date(now) })
        .where(eq(apiTokens.id, tokenRow.id));
    }

    c.set("session", {
      userId: tokenRow.userId,
      tenantId: tokenRow.tenantId,
    });
    c.set("authMethod", "token");
    await next();
    return;
  }

  const token = getCookie(c, SESSION_COOKIE);
  if (!token) {
    return unauthorized(c);
  }

  let result: SessionReadResult | null = null;
  try {
    result = await readSessionWithRenewal(c.env.SESSIONS, token);
  } catch {
    return unauthorized(c);
  }
  if (!result) {
    return unauthorized(c);
  }

  // KV only carries identity. Check the current D1 row on every protected
  // request so disabling a user immediately revokes existing sessions.
  const db = createDb(c.env);
  if (
    !(await isActiveUser(db, result.session.userId, result.session.tenantId))
  ) {
    return unauthorized(c);
  }

  if (result.renewed) {
    c.header("Set-Cookie", sessionCookie(token));
  }
  c.set("session", result.session);
  c.set("authMethod", "session");
  await next();
});

/** Requires a browser-session credential. API tokens must never manage other
 * API tokens, so a valid Bearer request gets 403 session_required (not 401,
 * which would falsely suggest the credential itself was rejected). Must run
 * after `requireAuth`. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("authMethod") !== "session") {
    return c.json({ error: "session_required" }, 403);
  }
  await next();
});

/** Requires at least one tenant-scoped membership with one of the given
 * roles. Must run after `requireAuth`. */
export const requireRole = (...roles: MembershipRole[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const session = c.get("session");
    const db = createDb(c.env);

    const rows = await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, session.userId),
          eq(memberships.tenantId, session.tenantId),
          inArray(memberships.role, roles),
          isNull(memberships.projectId),
        ),
      );

    if (rows.length === 0) {
      return c.json({ error: "forbidden" }, 403);
    }
    await next();
  });
