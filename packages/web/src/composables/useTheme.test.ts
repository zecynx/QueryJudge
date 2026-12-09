import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyTheme,
  initTheme,
  resolveTheme,
  setTheme,
  toggleTheme,
  useTheme,
} from "./useTheme";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
});

describe("theme resolution", () => {
  it("uses the stored preference first", () => {
    expect(resolveTheme("light")).toBe("light");
    expect(resolveTheme("dark")).toBe("dark");
  });

  it("defaults to dark for missing/invalid storage", () => {
    expect(resolveTheme(null)).toBe("dark");
    expect(resolveTheme("bogus")).toBe("dark");
  });
});

describe("theme application", () => {
  it("toggles the html dark class", () => {
    applyTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    applyTheme("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("persists manual choices", () => {
    setTheme("dark");
    expect(localStorage.getItem("qj-theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    toggleTheme();
    expect(localStorage.getItem("qj-theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("defaults to dark when nothing is stored", () => {
    initTheme();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("does not consult or follow the OS theme", () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn() });
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: matchMedia,
    });
    initTheme();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(matchMedia).not.toHaveBeenCalled();
  });

  it("lets a stored choice win over the dark default", () => {
    localStorage.setItem("qj-theme", "light");
    initTheme();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("survives blocked storage", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => initTheme()).not.toThrow();
    getItem.mockRestore();

    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => setTheme("dark")).not.toThrow();
    setItem.mockRestore();
  });

  it("exposes a reactive theme", () => {
    setTheme("dark");
    const { theme, isDark } = useTheme();
    expect(theme.value).toBe("dark");
    expect(isDark.value).toBe(true);
  });
});
