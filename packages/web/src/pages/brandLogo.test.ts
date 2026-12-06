import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const landing = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");
const login = readFileSync(resolve(process.cwd(), "src/pages/LoginPage.vue"), "utf8");
const setup = readFileSync(resolve(process.cwd(), "src/pages/SetupPage.vue"), "utf8");
const layout = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");

describe("brand logo on landing", () => {
  it("shows the logo icon in the nav wordmark", () => {
    expect(landing).toMatch(/<span class="wordmark">\s*<img[^>]*src="\/logo\.svg"[^>]*width="20"/);
    expect(landing).toMatch(/<img[^>]*alt=""[^>]*aria-hidden="true"[^>]*\/?>/);
  });

  it("removes the decorative square from the nav wordmark", () => {
    expect(landing).not.toMatch(/\.wordmark::before/);
  });

  it("shows a 14px logo icon in the footer wordmark", () => {
    expect(landing).toMatch(/footer-word[\s\S]{0,200}?src="\/logo\.svg"[\s\S]{0,100}?14/);
  });
});

describe("brand logo on login page", () => {
  it("shows a 44px logo icon in the brand lockup", () => {
    expect(login).toMatch(/brand-lockup[\s\S]{0,200}?<img[^>]*src="\/logo\.svg"[^>]*width="44"/);
  });

  it("removes the QJ placeholder badge", () => {
    expect(login).not.toMatch(/class="brand-mark"/);
    expect(login).not.toMatch(/>QJ</);
  });
});

describe("brand logo on setup page", () => {
  it("shows a 28px logo icon next to the wordmark", () => {
    expect(setup).toMatch(/setup-brand[\s\S]{0,300}?src="\/logo\.svg"[\s\S]{0,100}?28/);
  });
});

describe("brand logo in app header", () => {
  it("shows a 24px logo icon in the app brand", () => {
    expect(layout).toMatch(/app-brand[\s\S]{0,200}?src="\/logo\.svg"[\s\S]{0,100}?24/);
  });
});
