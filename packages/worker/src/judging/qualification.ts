import { and, eq } from "drizzle-orm";
import type { DrizzleDb } from "../db/client";
import { raterQualifications } from "../db/schema";

export type Qualification = "qualified" | "required" | "suspended";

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
