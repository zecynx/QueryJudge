import { effectScope } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEDIA_QUERY } from "../ui/breakpoints";
import { mockViewport, restoreViewport } from "../test/viewport";
import { useIsPhone, useMediaQuery } from "./useMediaQuery";

afterEach(() => { vi.restoreAllMocks(); restoreViewport(); });

describe("breakpoint contract", () => {
  it("exposes exactly the three workbench queries", () => {
    expect(MEDIA_QUERY).toEqual({
      phone: "(max-width: 639px)",
      compact: "(max-width: 959px)",
      laptop: "(max-width: 1279px)",
    });
  });
});

describe("useMediaQuery", () => {
  it("reads the initial match and updates on change", () => {
    const viewport = mockViewport(375);
    const scope = effectScope();
    const matches = scope.run(() => useIsPhone())!;
    expect(matches.value).toBe(true);
    viewport.set(1440);
    expect(matches.value).toBe(false);
    scope.stop();
  });

  it("removes the change listener on scope dispose", () => {
    const viewport = mockViewport(768);
    const scope = effectScope();
    scope.run(() => useMediaQuery(MEDIA_QUERY.compact));
    scope.stop();
    expect(viewport.listenerCount()).toBe(0);
  });

  it("stays false when matchMedia is unavailable", () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, value: undefined });
    const scope = effectScope();
    expect(scope.run(() => useIsPhone())!.value).toBe(false);
    scope.stop();
  });
});
