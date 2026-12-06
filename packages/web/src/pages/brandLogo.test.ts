import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const landing = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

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
