import { describe, expect, it } from "vitest";

import { resolveLandingCta } from "./landing-cta";

describe("resolveLandingCta", () => {
  it("sends logged-in users to the console regardless of instance type", () => {
    expect(resolveLandingCta({ loggedIn: true, demo: true, needsSetup: false })).toEqual({
      kind: "console",
    });
    expect(resolveLandingCta({ loggedIn: true, demo: false, needsSetup: false })).toEqual({
      kind: "console",
    });
  });

  it("offers the demo login on a demo instance", () => {
    expect(resolveLandingCta({ loggedIn: false, demo: true, needsSetup: false })).toEqual({
      kind: "demo",
    });
  });

  it("points a fresh self-hosted instance at setup", () => {
    expect(resolveLandingCta({ loggedIn: false, demo: false, needsSetup: true })).toEqual({
      kind: "setup",
    });
  });

  it("points an anonymous visitor on a self-hosted instance at login", () => {
    expect(resolveLandingCta({ loggedIn: false, demo: false, needsSetup: false })).toEqual({
      kind: "login",
    });
  });
});
