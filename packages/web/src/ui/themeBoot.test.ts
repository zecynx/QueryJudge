import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";

function runBoot(): void {
  new Function(script)();
}

function setSystemDark(matches: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockReturnValue({ matches, addEventListener: vi.fn() }),
  });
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
  it("follows the OS theme when nothing is stored", () => {
    setSystemDark(true);
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    document.documentElement.classList.remove("dark");
    setSystemDark(false);
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("treats invalid stored values like no preference", () => {
    localStorage.setItem("qj-theme", "bogus");
    setSystemDark(true);
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("still follows the OS when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => localStorage.getItem("qj-theme")).toThrow("blocked");
    setSystemDark(true);
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("lets a valid stored choice win over the system", () => {
    localStorage.setItem("qj-theme", "light");
    setSystemDark(true);
    runBoot();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
