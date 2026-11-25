import { and, eq, inArray, isNull } from "drizzle-orm";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import {
  readSessionWithRenewal,
  type SessionData,
  type SessionReadResult,
} from "../auth/session";
import { createDb } from "../db/client";
import { memberships, users, type MembershipRole } from "../db/schema";
import type { Env } from "../env";

export const SESSION_COOKIE = "re_session";
export const SESSION_MAX_AGE_SECONDS = 604800;

export interface AuthVariables {
  session: SessionData;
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

/** Resolves the `re_session` cookie into a KV session and stores it on
 * `c.set("session", ...)`. Any failure (missing, unknown, or corrupt
 * session) is a 401 — never a 500. */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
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
  const activeUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, result.session.userId),
        eq(users.tenantId, result.session.tenantId),
        eq(users.status, "active"),
      ),
    )
    .limit(1);
  if (activeUsers.length === 0) {
    return unauthorized(c);
  }

  if (result.renewed) {
    c.header("Set-Cookie", sessionCookie(token));
  }
  c.set("session", result.session);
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
