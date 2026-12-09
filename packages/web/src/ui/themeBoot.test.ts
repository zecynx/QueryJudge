import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";

function runBoot(): void {
  new Function(script)();
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("dark");
});

describe("boot theme script", () => {
  it("defaults to dark when nothing is stored, regardless of the OS theme", () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn() }),
    });
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("treats invalid stored values like no preference", () => {
    localStorage.setItem("qj-theme", "bogus");
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("defaults to dark when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => localStorage.getItem("qj-theme")).toThrow("blocked");
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("lets a valid stored light choice win over the default", () => {
    localStorage.setItem("qj-theme", "light");
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("keeps a stored dark choice", () => {
    localStorage.setItem("qj-theme", "dark");
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });
});
