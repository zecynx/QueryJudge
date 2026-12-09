import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const AUTH_OR_REDIRECT = new Set([
  "LandingPage.vue",
  "LoginPage.vue",
  "SetupPage.vue",
  "RoundRedirectPage.vue",
]);

describe("page shell usage", () => {
  it("gives every workbench page the shared shell", () => {
    const dir = resolve(process.cwd(), "src/pages");
    const offenders = readdirSync(dir)
      .filter((name) => name.endsWith(".vue") && !AUTH_OR_REDIRECT.has(name))
      .filter((name) => !readFileSync(resolve(dir, name), "utf8").includes("qj-page"));
    expect(offenders).toEqual([]);
  });
});
