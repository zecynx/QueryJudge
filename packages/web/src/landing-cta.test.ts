import { describe, expect, it } from "vitest";

import { resolveLandingCta } from "./landing-cta";

describe("resolveLandingCta", () => {
  it("always offers the role entries on a demo instance — even logged in, so visitors can switch roles", () => {
    expect(resolveLandingCta({ loggedIn: true, demo: true, needsSetup: false })).toEqual({
      kind: "demo",
    });
    expect(resolveLandingCta({ loggedIn: false, demo: true, needsSetup: false })).toEqual({
      kind: "demo",
    });
  });

  it("sends logged-in users to the console on self-hosted instances", () => {
    expect(resolveLandingCta({ loggedIn: true, demo: false, needsSetup: false })).toEqual({
      kind: "console",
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
