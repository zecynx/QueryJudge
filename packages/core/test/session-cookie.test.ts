import { describe, expect, it } from "vitest";
import {
  clearedSessionCookie,
  sessionCookie,
} from "../src/middleware/auth";

describe("session cookie Secure flag", () => {
  it("marks the cookie Secure by default", () => {
    expect(sessionCookie("token")).toContain("Secure");
    expect(clearedSessionCookie()).toContain("Secure");
  });

  it("omits Secure when plain HTTP is explicitly allowed", () => {
    expect(sessionCookie("token", false)).not.toContain("Secure");
    expect(clearedSessionCookie(false)).not.toContain("Secure");
  });
});
