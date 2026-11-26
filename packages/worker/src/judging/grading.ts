/**
 * Grading input validation helpers for the judging domain.
 *
 * Grades are integer levels in [0, levels); anything else is rejected with
 * `null` so callers can surface a single "invalid grade" error. A textual
 * reason is mandatory for low grades (0 and 1) to make negative judgments
 * auditable.
 */

/** Returns the grade as a number when valid, otherwise `null`. */
export function validateGrade(grade: unknown, levels: number): number | null {
  if (typeof grade !== "number" || !Number.isInteger(grade)) return null;
  if (grade < 0 || grade >= levels) return null;
  return grade;
}

/** Low grades (0, 1) require a reason; 2+ do not. */
export function reasonRequired(grade: number): boolean {
  return grade < 2;
}

/** Reads `levels` from a project's grading_config JSON, falling back to the
 * schema default (4) when the config is malformed or missing the field. */
export function parseLevels(raw: string): number {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && "levels" in parsed) {
      const levels = (parsed as { levels: unknown }).levels;
      if (typeof levels === "number" && Number.isInteger(levels) && levels > 0) {
        return levels;
      }
    }
  } catch {
    // Malformed config: keep the schema default.
  }
  return 4;
}
