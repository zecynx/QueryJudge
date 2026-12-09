type ChangeListener = (event: MediaQueryListEvent) => void;

interface QueryState {
  media: string;
  matches: boolean;
  listeners: Set<ChangeListener>;
}

export interface ViewportHandle {
  set(width: number): void;
  listenerCount(): number;
}

const originalMatchMedia =
  typeof window === "undefined" ? undefined : window.matchMedia;

let viewportWidth = 0;
let queries = new Set<QueryState>();

function parseMaxWidth(media: string): number | null {
  const match = /max-width:\s*(\d+)px/.exec(media);
  return match ? Number(match[1]) : null;
}

function evaluate(media: string, width: number): boolean {
  const maxWidth = parseMaxWidth(media);
  return maxWidth !== null && width <= maxWidth;
}

function createQueryList(media: string): MediaQueryList {
  const state: QueryState = {
    media,
    matches: evaluate(media, viewportWidth),
    listeners: new Set(),
  };
  queries.add(state);

  return {
    get media() { return state.media; },
    get matches() { return state.matches; },
    onchange: null,
    addEventListener(type: string, listener: ChangeListener) {
      if (type === "change") state.listeners.add(listener);
    },
    removeEventListener(type: string, listener: ChangeListener) {
      if (type === "change") state.listeners.delete(listener);
    },
    addListener(listener: ChangeListener) { state.listeners.add(listener); },
    removeListener(listener: ChangeListener) { state.listeners.delete(listener); },
    dispatchEvent() { return true; },
  } as unknown as MediaQueryList;
}

function installMatchMedia(): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => createQueryList(media),
  });
}

export function mockViewport(width: number): ViewportHandle {
  const states = new Set<QueryState>();
  queries = states;
  viewportWidth = width;
  installMatchMedia();

  return {
    set(next: number) {
      viewportWidth = next;
      for (const state of states) {
        const matches = evaluate(state.media, viewportWidth);
        if (matches === state.matches) continue;
        state.matches = matches;
        const event = { matches, media: state.media } as MediaQueryListEvent;
        for (const listener of [...state.listeners]) listener(event);
      }
    },
    listenerCount() {
      let count = 0;
      for (const state of states) count += state.listeners.size;
      return count;
    },
  };
}

export function restoreViewport(): void {
  queries = new Set();
  viewportWidth = 0;
  if (typeof window === "undefined") return;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
}
