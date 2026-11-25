import { zValidator } from "@hono/zod-validator";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { generateToken, hashPassword } from "../auth/crypto";
import { createDb } from "../db/client";
import { memberships, users } from "../db/schema";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";

const ROLES = [
  "tenant_admin",
  "project_manager",
  "rater",
  "arbitrator",
] as const;

const inviteSchema = z.object({
  email: z.email(),
  name: z.string().trim().min(1).max(100),
  role: z.enum(ROLES),
  projectId: z.string().optional(),
});

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    status: z.enum(["active", "disabled"]).optional(),
  })
  .strict();

/** A fresh initial password is 12 hex chars from a 256-bit random token.
 * It is returned exactly once — in the invite/reset response — and never
 * stored anywhere but its argon2 hash. */
function newInitialPassword(): string {
  return generateToken().slice(0, 12);
}

type MemberRow = {
  id: string;
  email: string;
  name: string;
  status: string;
  role: (typeof ROLES)[number];
  createdAt: Date;
};

function groupMembers(rows: MemberRow[]) {
  const byUser = new Map<string, {
    id: string;
    email: string;
    name: string;
    status: string;
    createdAt: Date;
    roles: string[];
  }>();
  for (const row of rows) {
    const member = byUser.get(row.id) ?? {
      id: row.id,
      email: row.email,
      name: row.name,
      status: row.status,
      createdAt: row.createdAt,
      roles: [],
    };
    member.roles.push(row.role);
    byUser.set(row.id, member);
  }
  return [...byUser.values()];
}

const app = new Hono<TenantAppEnv>();

// Member management is tenant-admin only.
const members = new Hono<TenantAppEnv>();
members.use("*", requireAuth, tenantScope);

members.get("/", requireRole("tenant_admin"), async (c) => {
  const db = createDb(c.env);
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      status: users.status,
      role: memberships.role,
      createdAt: users.createdAt,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .where(eq(memberships.tenantId, c.get("tenantId")));
  return c.json({ members: groupMembers(rows) });
});

members.post(
  "/",
  requireRole("tenant_admin"),
  zValidator("json", inviteSchema),
  async (c) => {
    const { email, name, role, projectId } = c.req.valid("json");
    const db = createDb(c.env);
    const tenantId = c.get("tenantId");

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing.length > 0) {
      return c.json({ error: "email_taken" }, 409);
    }

    const initialPassword = newInitialPassword();
    const passwordHash = await hashPassword(initialPassword);
    const userId = crypto.randomUUID();

    try {
      await db.insert(users).values({
        id: userId,
        tenantId,
        email,
        name,
        passwordHash,
      });
      await db.insert(memberships).values({
        id: crypto.randomUUID(),
        userId,
        tenantId,
        role,
        projectId: projectId ?? null,
      });
    } catch (err) {
      // A concurrent invite racing on the same email: the unique
      // constraint is the final arbiter.
      if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
        return c.json({ error: "email_taken" }, 409);
      }
      throw err;
    }

    return c.json(
      {
        user: { id: userId, email, name, status: "active", roles: [role] },
        initialPassword,
      },
      201,
    );
  },
);

members.patch(
  "/:id",
  requireRole("tenant_admin"),
  zValidator("json", patchSchema),
  async (c) => {
    const db = createDb(c.env);
    const id = c.req.param("id");
    const tenantId = c.get("tenantId");

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
      .limit(1);
    if (existing.length === 0) {
      return c.json({ error: "not_found" }, 404);
    }

    const body = c.req.valid("json");
    const patch: Partial<Pick<typeof users.$inferSelect, "name" | "status">> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.status !== undefined) patch.status = body.status;
    await db.update(users).set(patch).where(eq(users.id, id));

    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        status: users.status,
        role: memberships.role,
        createdAt: users.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(and(eq(memberships.userId, id), eq(memberships.tenantId, tenantId)));
    return c.json(groupMembers(rows)[0]);
  },
);

members.post("/:id/reset-password", requireRole("tenant_admin"), async (c) => {
  const db = createDb(c.env);
  const id = c.req.param("id");
  const tenantId = c.get("tenantId");

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
    .limit(1);
  if (existing.length === 0) {
    return c.json({ error: "not_found" }, 404);
  }

  const initialPassword = newInitialPassword();
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(initialPassword) })
    .where(eq(users.id, id));

  return c.json({ initialPassword });
});

app.route("/members", members);

// Role enum for front-end rendering: any authenticated user.
app.get("/roles/available", requireAuth, (c) => c.json({ roles: ROLES }));

export default app;
