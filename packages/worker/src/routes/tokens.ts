import { zValidator } from "../validation";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  API_TOKEN_LIMIT,
  generateApiToken,
  hashApiToken,
} from "../auth/api-token";
import { auditLog } from "../audit/log";
import { createDb } from "../db/client";
import { apiTokens, memberships, users } from "../db/schema";
import { requireAuth, requireSession } from "../middleware/auth";
import { demoGuard } from "../middleware/demo-guard";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

const createSchema = z.object({
  name: z.string().trim().min(1).max(64),
});

const tokens = new Hono<TenantAppEnv>();

// Token management is session-only (Bearer tokens cannot manage tokens),
// tenant-scoped, and blocked for the shared demo account on create.
tokens.use("*", requireAuth, requireSession, tenantScope);

async function isTenantAdmin(
  db: ReturnType<typeof createDb>,
  userId: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.tenantId, tenantId),
        eq(memberships.role, "tenant_admin"),
        isNull(memberships.projectId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

tokens.post("/", demoGuard, zValidator("json", createSchema), async (c) => {
  const db = dbFor(c);
  const session = c.get("session");
  const tenantId = c.get("tenantId");
  const { name } = c.req.valid("json");

  const { token, prefix } = generateApiToken();
  const tokenHash = await hashApiToken(token);
  const id = crypto.randomUUID();
  const createdAt = new Date();

  // Atomic cap: a single INSERT … SELECT counts active tokens and inserts in
  // the same statement, so concurrent creates cannot both pass the check and
  // exceed API_TOKEN_LIMIT. D1 applies the statement as one write transaction.
  const inserted = await db.run(sql`
    INSERT INTO "api_tokens"
      ("id", "tenant_id", "user_id", "name", "token_hash", "prefix", "created_at")
    SELECT
      ${id},
      ${tenantId},
      ${session.userId},
      ${name},
      ${tokenHash},
      ${prefix},
      ${Math.floor(createdAt.getTime() / 1000)}
    WHERE (
      SELECT COUNT(*) FROM "api_tokens"
      WHERE "tenant_id" = ${tenantId}
        AND "user_id" = ${session.userId}
        AND "revoked_at" IS NULL
    ) < ${API_TOKEN_LIMIT}
  `);
  if (inserted.meta.changes === 0) {
    return c.json({ error: "token_limit_reached" }, 409);
  }

  // The plaintext token is returned exactly once and never audited.
  await auditLog(db, {
    tenantId,
    userId: session.userId,
    action: "token.create",
    entity: "api_token",
    entityId: id,
    detail: { name, prefix },
  });

  // The response carries the plaintext token exactly once; keep it out of any
  // intermediary or browser cache.
  c.header("Cache-Control", "no-store");
  return c.json({ id, name, prefix, token, createdAt }, 201);
});

tokens.get("/", async (c) => {
  const db = dbFor(c);
  const session = c.get("session");
  const tenantId = c.get("tenantId");

  // A non-admin passing ?all=1 simply gets their own list.
  const all =
    c.req.query("all") === "1" &&
    (await isTenantAdmin(db, session.userId, tenantId));

  if (all) {
    const rows = await db
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        prefix: apiTokens.prefix,
        createdAt: apiTokens.createdAt,
        lastUsedAt: apiTokens.lastUsedAt,
        revokedAt: apiTokens.revokedAt,
        userEmail: users.email,
      })
      .from(apiTokens)
      .innerJoin(users, eq(apiTokens.userId, users.id))
      .where(eq(apiTokens.tenantId, tenantId))
      .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
    return c.json({ tokens: rows });
  }

  const rows = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.tenantId, tenantId),
        eq(apiTokens.userId, session.userId),
      ),
    )
    .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
  return c.json({ tokens: rows });
});

tokens.delete("/:id", async (c) => {
  const db = dbFor(c);
  const session = c.get("session");
  const tenantId = c.get("tenantId");
  const id = c.req.param("id");

  const rows = await db
    .select({
      id: apiTokens.id,
      userId: apiTokens.userId,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
    })
    .from(apiTokens)
    .where(and(eq(apiTokens.id, id), eq(apiTokens.tenantId, tenantId)))
    .limit(1);
  const row = rows[0];

  // Unknown, cross-tenant, and other users' tokens are indistinguishable
  // for non-admins: all 404.
  if (
    !row ||
    (row.userId !== session.userId &&
      !(await isTenantAdmin(db, session.userId, tenantId)))
  ) {
    return c.json({ error: "not_found" }, 404);
  }

  // Conditional transition: only one racing DELETE can flip revoked_at from
  // NULL, and only that request writes the audit row. An already-revoked
  // token changes 0 rows and stays 200 {ok:true} (idempotent, no audit).
  const transition = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)));
  if (transition.meta.changes === 1) {
    await auditLog(db, {
      tenantId,
      userId: session.userId,
      action: "token.revoke",
      entity: "api_token",
      entityId: id,
      detail: { name: row.name, prefix: row.prefix },
    });
  }

  return c.json({ ok: true });
});

export default tokens;
