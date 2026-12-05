import { zValidator } from "../validation";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { createSession, destroySession } from "../auth/session";
import { memberships, setupState, tenants, users } from "../db/schema";
import {
  SESSION_COOKIE,
  clearedSessionCookie,
  requireAuth,
  sessionCookie,
  type AppEnv,
} from "../middleware/auth";
import { dbFor, services } from "../runtime/context";

const registerSchema = z.object({
  email: z.email(),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(128),
});

const auth = new Hono<AppEnv>();

auth.post("/register", zValidator("json", registerSchema), async (c) => {
  const { email, name, password } = c.req.valid("json");
  const db = dbFor(c);

  // First-user bootstrap: the sentinel closes registration and its primary
  // key arbitrates every concurrent attempt, regardless of email.
  const existing = await db.select({ id: setupState.id }).from(setupState).limit(1);
  if (existing.length > 0) {
    return c.json({ error: "registration_closed" }, 403);
  }

  const tenantId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const passwordHash = await services(c).passwords.hash(password);

  try {
    await db.unitOfWork((tx) => [
      tx.insert(setupState).values({ id: "bootstrap" }),
      tx.insert(tenants).values({ id: tenantId, name: `${name} 的团队` }),
      tx.insert(users).values({
        id: userId,
        tenantId,
        email,
        name,
        passwordHash,
      }),
      tx.insert(memberships).values({
        id: crypto.randomUUID(),
        userId,
        tenantId,
        role: "tenant_admin",
      }),
    ]);
  } catch (err) {
    if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
      if (err.message.includes("setup_state.id")) {
        return c.json({ error: "bootstrap_conflict" }, 409);
      }
      if (err.message.includes("users.email")) {
        return c.json({ error: "email_taken" }, 409);
      }
    }
    throw err;
  }

  const token = await createSession(services(c).sessions, { userId, tenantId });
  c.header("Set-Cookie", sessionCookie(token, services(c).config.secureCookies !== false));
  return c.json({
    user: { id: userId, email, name, roles: ["tenant_admin"] },
  });
});

auth.post("/login", zValidator("json", loginSchema), async (c) => {
  const { email, password } = c.req.valid("json");
  const db = dbFor(c);

  const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const user = rows[0];

  // Do not distinguish unknown email from wrong password.
  const ok =
    user !== undefined &&
    user.status === "active" &&
    (await services(c).passwords.verify(user.passwordHash, password));
  if (!ok) {
    return c.json({ error: "invalid_credentials" }, 401);
  }

  const token = await createSession(services(c).sessions, {
    userId: user.id,
    tenantId: user.tenantId,
  });
  c.header("Set-Cookie", sessionCookie(token, services(c).config.secureCookies !== false));
  return c.json({
    user: { id: user.id, email: user.email, name: user.name },
  });
});

auth.post("/logout", requireAuth, async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await destroySession(services(c).sessions, token);
  }
  c.header(
    "Set-Cookie",
    clearedSessionCookie(services(c).config.secureCookies !== false),
  );
  return c.json({ ok: true });
});

auth.get("/me", requireAuth, async (c) => {
  const session = c.get("session");
  const db = dbFor(c);

  const rows = await db.select().from(users).where(eq(users.id, session.userId)).limit(1);
  const user = rows[0];
  if (!user || user.status !== "active") {
    return c.json({ error: "unauthorized" }, 401);
  }

  const roleRows = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, session.userId),
        eq(memberships.tenantId, session.tenantId),
      ),
    );

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      roles: roleRows.map((r) => r.role),
    },
  });
});

export default auth;
