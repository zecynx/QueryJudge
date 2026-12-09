import { createApp, nextTick, type App, type Component } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RelevanceField from "./RelevanceField.vue";

let app: App | null = null;
let context: ReturnType<typeof createContext>;

function createContext() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    setLineDash: vi.fn(),
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "round",
  };
}

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  app = createApp(RelevanceField as Component);
  app.mount(el);
  return el;
}

function setReducedMotion(reduce: boolean): void {
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }) as unknown as MediaQueryList);
}

class IntersectionObserverStub {
  private readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }

  observe(): void {
    this.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }

  disconnect(): void {}

  unobserve(): void {}

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

beforeEach(() => {
  context = createContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("landing relevance field", () => {
  it("paints a decorative relevance matrix with no controls", () => {
    setReducedMotion(true);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);

    const el = mount();
    const field = el.querySelector(".relevance-field");

    expect(field?.getAttribute("aria-hidden")).toBe("true");
    expect(field?.getAttribute("data-mode")).toBe("matrix");
    expect(field?.getAttribute("data-motion")).toBe("static");
    expect(el.querySelectorAll("canvas")).toHaveLength(1);
    expect(el.querySelectorAll("a, button, input, select, [tabindex]")).toHaveLength(0);
    expect(context.clearRect).toHaveBeenCalled();
    expect(context.fillRect).toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
  });

  it("animates the field when motion is allowed", async () => {
    setReducedMotion(false);
    let frameCallback: FrameRequestCallback | null = null;
    const raf = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frameCallback = callback;
        return 1;
      });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const el = mount();
    const field = el.querySelector(".relevance-field");
    await nextTick();

    expect(field?.getAttribute("data-motion")).toBe("animated");
    expect(raf).toHaveBeenCalled();
    expect(frameCallback).not.toBeNull();

    context.clearRect.mockClear();
    context.fillRect.mockClear();
    frameCallback?.(16.667);

    expect(context.clearRect).toHaveBeenCalled();
    expect(context.fillRect).toHaveBeenCalled();
  });

  it("survives a canvas without a 2d context", () => {
    setReducedMotion(false);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);

    const el = mount();
    const field = el.querySelector(".relevance-field");

    expect(field?.getAttribute("data-motion")).toBe("static");
    expect(raf).not.toHaveBeenCalled();
  });
});
