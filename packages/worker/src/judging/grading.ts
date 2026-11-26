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
