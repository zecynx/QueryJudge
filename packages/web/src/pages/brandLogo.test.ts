import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const landing = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");
const login = readFileSync(resolve(process.cwd(), "src/pages/LoginPage.vue"), "utf8");
const setup = readFileSync(resolve(process.cwd(), "src/pages/SetupPage.vue"), "utf8");
const layout = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");

// The integrated lockup (magnifier-Q as the letter Q of "QueryJudge") replaces
// the icon+text combo. viewBox 168×26.2 at font-size 28 units, so display
// height ≈ fontSize × 26.2/28.

describe("integrated wordmark lockup", () => {
  it("uses the lockup as the whole nav wordmark", () => {
    expect(landing).toMatch(/<span class="wordmark">\s*<img[^>]*src="\/logo-lockup\.svg"[^>]*height="17"/);
    // No separate text or icon remains inside the wordmark
    expect(landing).not.toMatch(/<span class="wordmark">[^<]*QueryJudge/);
    expect(landing).not.toMatch(/\.wordmark::before/);
    expect(landing).not.toMatch(/<span class="wordmark">\s*<img[^>]*\/logo\.svg/);
  });

  it("uses the lockup in the footer wordmark", () => {
    expect(landing).toMatch(/footer-word[\s\S]{0,200}?src="\/logo-lockup\.svg"[\s\S]{0,100}?height="12"/);
    expect(landing).not.toMatch(/<span class="footer-word">[^<]*QueryJudge/);
  });

  it("uses the lockup on the login brand", () => {
    expect(login).toMatch(/brand-lockup[\s\S]{0,200}?<img[^>]*src="\/logo-lockup\.svg"[^>]*height="30"/);
    expect(login).not.toMatch(/class="brand-mark"/);
    expect(login).not.toMatch(/>QJ</);
    expect(login).not.toMatch(/<div class="brand-wordmark">/);
  });

  it("uses the lockup on the setup brand", () => {
    expect(setup).toMatch(/setup-brand[\s\S]{0,300}?src="\/logo-lockup\.svg"[\s\S]{0,100}?height="17"/);
    expect(setup).not.toMatch(/<span class="brand-wordmark">/);
  });

  it("uses the lockup in the app header brand", () => {
    expect(layout).toMatch(/app-brand[\s\S]{0,200}?src="\/logo-lockup\.svg"[\s\S]{0,100}?height="16"/);
  });

  it("names the brand for screen readers", () => {
    for (const source of [landing, login, setup, layout]) {
      expect(source).toMatch(/<img[^>]*src="\/logo-lockup\.svg"[^>]*alt="QueryJudge"/);
    }
  });
});

describe("logo assets (2026-12 official version)", () => {
  const lockup = readFileSync(resolve(process.cwd(), "public/logo-lockup.svg"), "utf8");

  it("lockup is the official dark version trimmed to its artwork", () => {
    expect(lockup).toContain('viewBox="179 166 1396 219"');
    expect(lockup).toContain("#FBFCFD");
    expect(lockup).toContain("#68A8FD");
    expect(lockup).not.toContain("<text");
    expect(lockup).not.toContain("@font-face");
  });

  const icon = readFileSync(resolve(process.cwd(), "public/logo.svg"), "utf8");

  it("favicon is the new Q on a dark rounded tile", () => {
    expect(icon).toContain('viewBox="0 0 512 512"');
    expect(icon).toContain('fill="#111113"');
    expect(icon).toContain('rx="112"');
    expect(icon).toContain("#FBFCFD");
    expect(icon).toContain("#68A8FD");
  });

  it("light lockup is trimmed to its artwork and keeps the official colors", () => {
    const light = readFileSync(resolve(process.cwd(), "public/logo-lockup-light.svg"), "utf8");
    expect(light).toContain('viewBox="225 210 1754 278"');
    expect(light).not.toContain("<metadata>");
    expect(light).not.toContain("M0 0L2172 0L2172 724L0 724L0 0Z");
    expect(light).toContain("#042262");
    expect(light).toContain("#0267FE");
    expect(light).toContain("#76A7FD");
    for (const source of [landing, login, setup, layout]) {
      expect(source).not.toContain("logo-lockup-light");
    }
  });

  it("leaves no references to the retired dark-tile icon", () => {
    for (const source of [landing, login, setup, layout]) {
      expect(source).not.toContain("logo-dark");
    }
  });
});
