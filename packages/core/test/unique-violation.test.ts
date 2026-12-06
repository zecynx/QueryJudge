import { describe, expect, it } from "vitest";
import { isUniqueViolation } from "../src/db/dialect";

const wrapped = (message: string, cause?: Error) =>
  new Error(message, cause === undefined ? undefined : { cause });

describe("isUniqueViolation", () => {
  it("classifies each SQLite target", () => {
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: users.email"), "users.email")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: setup_state.id"), "setup_state.id")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: assignments.pair_id, assignments.user_id"), "assignments.pair_user")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: judgments.assignment_id"), "judgments.assignment")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: arbitrations.pair_id"), "arbitrations.pair")).toBe(true);
  });

  it("walks the cause chain", () => {
    expect(isUniqueViolation(wrapped("Failed query: insert", new Error("UNIQUE constraint failed: users.email")), "users.email")).toBe(true);
  });

  it("does not mislabel another target", () => {
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: users.email"), "arbitrations.pair")).toBe(false);
  });
});
