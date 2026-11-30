import { describe, expect, it } from "vitest";

import { demoCredentials } from "./demo";

describe("demoCredentials", () => {
  it("returns the rater and admin demo credentials", () => {
    expect(demoCredentials("rater").email).toBe("demo-rater@queryjudge.dev");
    expect(demoCredentials("admin").email).toBe("demo-admin@queryjudge.dev");
    expect(demoCredentials("rater").password).toBe("demo2026");
    expect(demoCredentials("admin").password).toBe("demo2026");
  });
});
