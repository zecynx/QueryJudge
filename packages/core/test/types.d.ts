// The Worker runtime types augment `Body.json()` with a generic result type.
// Core tests run on Node + DOM types, which only declare `json(): Promise<any>`.
// Restore the Workers signature so moved tests can keep their existing casts.
interface Body {
  json<T = unknown>(): Promise<T>;
}
