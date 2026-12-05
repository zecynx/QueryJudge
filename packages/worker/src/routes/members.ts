import { zValidator } from "../validation";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { generateToken } from "../auth/crypto";
import { auditLog } from "../audit/log";
import { memberships, projects, users } from "../db/schema";
import { unitOfWork } from "../db/unit-of-work";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor, services } from "../runtime/context";

const ROLES = [
  "tenant_admin",
  "project_manager",
  "rater",
  "arbitrator",
] as const;

const inviteSchema = z
  .object({
    email: z.email(),
    name: z.string().trim().min(1).max(100),
    role: z.enum(ROLES),
    projectId: z.string().optional(),
  })
  .refine(
    (data) =>
      data.projectId === undefined ||
      (data.role !== "tenant_admin" && data.role !== "project_manager"),
    {
      path: ["projectId"],
      message: "Tenant-level roles cannot be scoped to a project",
    },
  );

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
  const db = dbFor(c);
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
    const db = dbFor(c);
    const tenantId = c.get("tenantId");

    if (projectId !== undefined) {
      const projectRows = await db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
        .limit(1);
      if (projectRows.length === 0) {
        return c.json({ error: "invalid_project" }, 400);
      }
    }

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing.length > 0) {
      return c.json({ error: "email_taken" }, 409);
    }

    const initialPassword = newInitialPassword();
    const passwordHash = await services(c).passwords.hash(initialPassword);
    const userId = crypto.randomUUID();

    try {
      await unitOfWork(db, (tx) => [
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
          role,
          projectId: projectId ?? null,
        }),
      ]);
    } catch (err) {
      // A concurrent invite racing on the same email: the unique
      // constraint is the final arbiter. Other constraint errors must not
      // be mislabeled, and the batch leaves no membership-less user.
      if (err instanceof Error && err.message.includes("users.email")) {
        return c.json({ error: "email_taken" }, 409);
      }
      throw err;
    }

    // Tenant-level action (project_id stays null); the initial password is
    // never audited.
    await auditLog(db, {
      tenantId,
      userId: c.get("session").userId,
      action: "member.invite",
      entity: "user",
      entityId: userId,
      detail: { email, role, ...(projectId !== undefined ? { project_id: projectId } : {}) },
    });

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
    const db = dbFor(c);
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
    if (body.status === "disabled") {
      // Atomic last-admin guard: one conditional UPDATE decides the disable.
      // The update only takes effect when the target is not an active
      // tenant-level tenant_admin, or when at least one OTHER active
      // tenant-level tenant_admin exists. Because it is a single statement,
      // two concurrent disables of the last two admins cannot both succeed.
      const setName =
        body.name !== undefined ? sql`"name" = ${body.name}, ` : sql``;
      const result = await db.run(sql`
        UPDATE "users" SET ${setName}"status" = 'disabled'
        WHERE "users"."id" = ${id} AND (
          "users"."status" != 'active'
          OR NOT EXISTS (
            SELECT 1 FROM "memberships"
            WHERE "memberships"."user_id" = "users"."id"
              AND "memberships"."tenant_id" = ${tenantId}
              AND "memberships"."role" = 'tenant_admin'
              AND "memberships"."project_id" IS NULL
          )
          OR EXISTS (
            SELECT 1 FROM "memberships" INNER JOIN "users" AS "other_users"
              ON "other_users"."id" = "memberships"."user_id"
            WHERE "memberships"."tenant_id" = ${tenantId}
              AND "memberships"."role" = 'tenant_admin'
              AND "memberships"."project_id" IS NULL
              AND "other_users"."tenant_id" = ${tenantId}
              AND "other_users"."status" = 'active'
              AND "memberships"."user_id" != "users"."id"
          )
        )
      `);
      if (result.meta.changes === 0) {
        // The guard rejected the write. Distinguish a vanished/cross-tenant
        // target (404, matching the pre-check contract) from the last-admin
        // case (409).
        const stillThere = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
          .limit(1);
        if (stillThere.length === 0) {
          return c.json({ error: "not_found" }, 404);
        }
        return c.json({ error: "last_admin" }, 409);
      }
    } else {
      const patch: Partial<Pick<typeof users.$inferSelect, "name" | "status">> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.status !== undefined) patch.status = body.status;
      await db.update(users).set(patch).where(eq(users.id, id));
    }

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
  const db = dbFor(c);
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
    .set({ passwordHash: await services(c).passwords.hash(initialPassword) })
    .where(eq(users.id, id));

  // The new password is never audited.
  await auditLog(db, {
    tenantId,
    userId: c.get("session").userId,
    action: "member.reset_password",
    entity: "user",
    entityId: id,
  });

  return c.json({ initialPassword });
});

app.route("/members", members);

// Role enum for front-end rendering: any authenticated user.
app.get("/roles/available", requireAuth, (c) => c.json({ roles: ROLES }));

export default app;
