import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { memberships, raterQualifications, users } from "@queryjudge/core/db/schema";

export type Qualification = "qualified" | "required" | "suspended";

/** Membership predicate shared by ordinary dispatch and resample candidacy.
 * Admin/PM handling intentionally matches the existing tasks/next gate;
 * raters must belong to this project or to the whole tenant. */
function dispatchMembershipPredicate(projectId: string) {
  return or(
    inArray(memberships.role, ["tenant_admin", "project_manager"]),
    and(
      eq(memberships.role, "rater"),
      or(isNull(memberships.projectId), eq(memberships.projectId, projectId)),
    ),
  );
}

/** Whether one user has a membership accepted by tasks/next. User status and
 * qualification are checked separately so the route can preserve its
 * 403/required/suspended response contract. */
export async function hasDispatchMembership(
  db: DrizzleDb,
  tenantId: string,
  userId: string,
  projectId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.tenantId, tenantId),
        dispatchMembershipPredicate(projectId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** All users who can actually receive ordinary dispatch in this project:
 * active, qualified, and holding an accepted membership. Resampling uses the
 * same predicate so it never assigns work to an account tasks/next rejects. */
export async function listDispatchEligibleUserIds(
  db: DrizzleDb,
  tenantId: string,
  projectId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: raterQualifications.userId })
    .from(raterQualifications)
    .innerJoin(
      users,
      and(eq(users.id, raterQualifications.userId), eq(users.status, "active")),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.userId, users.id),
        eq(memberships.tenantId, tenantId),
        dispatchMembershipPredicate(projectId),
      ),
    )
    .where(
      and(
        eq(raterQualifications.projectId, projectId),
        eq(raterQualifications.status, "qualified"),
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * Rater qualification state for one project (M4).
 *
 * A rater_qualifications row exists only after a passed exam ('qualified')
 * or a breaker suspension ('suspended'); no row means the rater never
 * qualified here → 'required'.
 */
export async function getQualification(
  db: DrizzleDb,
  projectId: string,
  userId: string,
): Promise<Qualification> {
  const rows = await db
    .select({ status: raterQualifications.status })
    .from(raterQualifications)
    .where(
      and(
        eq(raterQualifications.projectId, projectId),
        eq(raterQualifications.userId, userId),
      ),
    )
    .limit(1);
  return rows[0]?.status ?? "required";
}

export interface ExamConfig {
  examSize: number;
  examPassScore: number;
}

export const DEFAULT_EXAM_SIZE = 30;
export const DEFAULT_EXAM_PASS_SCORE = 0.85;

/** Reads examSize/examPassScore from a project's qc_config JSON, falling
 * back per field to the plan defaults (30 / 0.85) when the config is
 * malformed or a value is out of range. */
export function parseExamConfig(raw: string): ExamConfig {
  let examSize = DEFAULT_EXAM_SIZE;
  let examPassScore = DEFAULT_EXAM_PASS_SCORE;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object") {
      const config = parsed as Record<string, unknown>;
      if (
        typeof config.examSize === "number" &&
        Number.isInteger(config.examSize) &&
        config.examSize > 0
      ) {
        examSize = config.examSize;
      }
      if (
        typeof config.examPassScore === "number" &&
        config.examPassScore >= 0 &&
        config.examPassScore <= 1
      ) {
        examPassScore = config.examPassScore;
      }
    }
  } catch {
    // Malformed config: keep the defaults.
  }
  return { examSize, examPassScore };
}
