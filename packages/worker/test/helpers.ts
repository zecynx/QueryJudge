/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { buildServices } from "../src/adapters/cloudflare/services";
import { createSession } from "@queryjudge/core/auth/session";
import type { DrizzleDb } from "../src/db/client";
import {
  memberships,
  raterQualifications,
  users,
  type MembershipRole,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import type { Services } from "@queryjudge/core/runtime/services";

/** Builds the runtime services from a test env, mirroring the Cloudflare
 *  adapter entry. Workers-only binds (queues, AI) are optional and naturally
 *  degrade the same way production does when absent. */
export function servicesFor(env: Env): Services {
  return buildServices(env);
}

/**
 * M4 test fixtures. The tasks/next dispatch gate requires a project
 * rater (or tenant admin/PM) membership plus a 'qualified'
 * rater_qualifications row; these helpers build both.
 */

/** Upserts a qualified rater_qualifications row for (projectId, userId),
 * clearing any previous suspension. */
export async function qualifyRater(
  db: DrizzleDb,
  projectId: string,
  userId: string,
): Promise<void> {
  await db
    .insert(raterQualifications)
    .values({
      id: crypto.randomUUID(),
      projectId,
      userId,
      status: "qualified",
      examScore: 1,
      qualifiedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [raterQualifications.projectId, raterQualifications.userId],
      set: { status: "qualified", suspendedAt: null, suspendReason: null },
    });
}

/** Creates a user with a tenant-level membership (default role 'rater')
 * and a qualified qualification row for projectId, plus a session cookie. */
export async function makeQualifiedRater(
  db: DrizzleDb,
  sessions: KVNamespace,
  opts: {
    email: string;
    tenantId: string;
    projectId: string;
    role?: MembershipRole;
  },
): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: opts.tenantId,
    email: opts.email,
    name: opts.email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId: opts.tenantId,
    role: opts.role ?? "rater",
  });
  await qualifyRater(db, opts.projectId, userId);
  const token = await createSession(sessions, {
    userId,
    tenantId: opts.tenantId,
  });
  return { userId, cookie: `re_session=${token}` };
}
