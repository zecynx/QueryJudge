// Query-set sampling core (query-sets + sampling feature, Task 2).
//
// Pure functions over an in-memory query library — no D1, no I/O. The
// routes (Task 5) persist {spec, seed} and call drawSample; the determinism
// contract is: same spec + same seed + same library ⇒ identical member
// list (order included), so any draw can be reproduced or audited later.
//
// This task lands the shared type contracts (consumed verbatim by Tasks
// 3–5), the mulberry32 PRNG, filter/frame handling and the "random"
// method. The stratified/pps branches are placeholders that throw
// SamplingError("invalid_spec") until Tasks 3/4 implement their semantics.

export interface LibraryQuery {
  id: string;
  frequency: number | null;
  category: string | null;
  queryType: string | null;
}

export interface SampleFilters {
  category?: string;
  queryType?: string;
}

export type SamplingSpec =
  | { method: "random"; size: number; seed: number; filters?: SampleFilters }
  | {
      method: "stratified";
      seed: number;
      filters?: SampleFilters;
      strata: StrataSpec;
    }
  | { method: "pps"; size: number; seed: number; filters?: SampleFilters };

// Declared here so Tasks 3–5 can import it; its semantics arrive in Task 3.
export type StrataSpec =
  | {
      mode: "auto_quantile";
      tiers?: { head: number; mid: number; tail: number };
      quota: Record<string, number>;
    }
  | {
      mode: "manual";
      boundaries: { key: string; minFreq: number }[];
      quota: Record<string, number>;
    };

export interface DrawnMember {
  queryId: string;
  stratum: string | null;
  inclusionProb: number;
}

export interface DrawStats {
  frameSize: number;
  excludedNullFrequency: number;
  strata: { key: string; population: number; quota: number }[];
}

export interface DrawResult {
  members: DrawnMember[];
  stats: DrawStats;
}

export class SamplingError extends Error {
  constructor(
    readonly code:
      | "empty_frame"
      | "quota_exceeds_population"
      | "invalid_spec",
  ) {
    super(code);
    this.name = "SamplingError";
  }
}

/** mulberry32 PRNG: tiny seeded generator, uniform floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Draws members from the library per spec. Deterministic: the same spec,
 * seed and library always yield the identical member list, so a persisted
 * {spec, seed} pair is sufficient to reproduce a draw.
 *
 * Filters are applied first (exact match on the given keys only) to form
 * the frame; an empty frame with a requested amount > 0 throws
 * SamplingError("empty_frame").
 */
export function drawSample(
  spec: SamplingSpec,
  library: LibraryQuery[],
): DrawResult {
  const frame = applyFilters(spec.filters, library);
  switch (spec.method) {
    case "random":
      return drawRandom(spec, frame);
    case "stratified":
    case "pps":
      // Placeholders — Tasks 3/4 replace these branches.
      throw new SamplingError("invalid_spec");
  }
}

/** Exact-match filtering; absent keys do not constrain the frame. */
function applyFilters(
  filters: SampleFilters | undefined,
  library: LibraryQuery[],
): LibraryQuery[] {
  if (!filters) return library;
  return library.filter(
    (q) =>
      (filters.category === undefined || q.category === filters.category) &&
      (filters.queryType === undefined || q.queryType === filters.queryType),
  );
}

function drawRandom(
  spec: Extract<SamplingSpec, { method: "random" }>,
  frame: LibraryQuery[],
): DrawResult {
  if (frame.length === 0 && spec.size > 0) {
    throw new SamplingError("empty_frame");
  }
  const rng = mulberry32(spec.seed);
  const take = Math.min(spec.size, frame.length);
  // Partial Fisher–Yates from the head: after i swaps the first i entries
  // are a uniform sample without replacement, so `take` draws cost `take`
  // swaps instead of a full shuffle. Copy first — never mutate the caller's
  // library.
  const pool = frame.slice();
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rng() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return {
    members: pool.slice(0, take).map((q) => ({
      queryId: q.id,
      stratum: null,
      inclusionProb: take / frame.length,
    })),
    stats: {
      frameSize: frame.length,
      excludedNullFrequency: 0,
      strata: [],
    },
  };
}
