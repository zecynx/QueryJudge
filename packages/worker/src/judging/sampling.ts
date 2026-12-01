// Query-set sampling core (query-sets + sampling feature, Tasks 2–3).
//
// Pure functions over an in-memory query library — no D1, no I/O. The
// routes (Task 5) persist {spec, seed} and call drawSample; the determinism
// contract is: same spec + same seed + same library ⇒ identical member
// list (order included), so any draw can be reproduced or audited later.
//
// Task 2 landed the shared type contracts (consumed verbatim by Tasks
// 3–5), the mulberry32 PRNG, filter/frame handling and the "random"
// method. Task 3 implements the stratified branch (auto_quantile / manual
// with an unknown-frequency stratum). Task 4 implements the pps branch
// (Efraimidis–Spirakis weighted sampling without replacement).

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

// Declared in Task 2 so Tasks 3–5 can import it; drawStratified below
// implements its semantics.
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
  /**
   * Effective frequency cut points, present only for stratified draws.
   * auto_quantile materializes its rank-based cuts into numeric minFreq
   * values (each tier's actual minimum frequency) so the draw can be
   * archived and audited; manual echoes the validated, desc-sorted
   * boundaries. The unknown stratum never appears here — it has no
   * frequency cut point, only a quota.
   */
  boundaries?: { key: string; minFreq: number }[];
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

/**
 * Stratum key reserved for queries whose frequency is null. Null-frequency
 * queries never enter a frequency stratum and never influence quantile cut
 * points; they are drawn only via quota[UNKNOWN_STRATUM] (default 0).
 */
export const UNKNOWN_STRATUM = "unknown";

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
      return drawStratified(spec, frame);
    case "pps":
      return drawPps(spec, frame);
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

/**
 * PPS draw (Task 4): probability-proportional-to-size sampling without
 * replacement via the Efraimidis–Spirakis scheme. One seeded RNG assigns
 * every eligible query a key
 *
 *   k = rand()^(1 / frequency)
 *
 * and the `size` largest keys win. Larger frequencies make k
 * stochastically larger, so selection is proportional to frequency in
 * expectation; a single pass over the frame costs one rand() per eligible
 * query. Key ties break by query id (lexicographic asc) so the draw stays
 * deterministic even on exact floating-point key collisions.
 *
 * Eligibility: only frequency > 0 queries participate; null AND zero
 * frequencies are both excluded and both counted in
 * stats.excludedNullFrequency. When size >= eligible count every eligible
 * query is drawn with inclusionProb exactly 1 (certain inclusion);
 * otherwise inclusionProb = min(1, size * frequency / Σf) with Σf summed
 * over ALL eligible queries, not just the drawn ones.
 */
function drawPps(
  spec: Extract<SamplingSpec, { method: "pps" }>,
  frame: LibraryQuery[],
): DrawResult {
  const eligible = frame.filter(
    (q): q is LibraryQuery & { frequency: number } =>
      q.frequency !== null && q.frequency > 0,
  );
  const excludedNullFrequency = frame.length - eligible.length;
  if (spec.size > 0 && eligible.length === 0) {
    throw new SamplingError("empty_frame");
  }

  const rng = mulberry32(spec.seed);
  const keyed = eligible.map((q) => ({
    q,
    key: Math.pow(rng(), 1 / q.frequency),
  }));
  keyed.sort(
    (a, b) =>
      b.key - a.key || (a.q.id < b.q.id ? -1 : a.q.id > b.q.id ? 1 : 0),
  );

  const take = Math.min(spec.size, eligible.length);
  const totalFrequency = eligible.reduce((sum, q) => sum + q.frequency, 0);
  return {
    members: keyed.slice(0, take).map(({ q }) => ({
      queryId: q.id,
      stratum: null,
      inclusionProb:
        take === eligible.length
          ? 1
          : Math.min(1, (spec.size * q.frequency) / totalFrequency),
    })),
    stats: {
      frameSize: frame.length,
      excludedNullFrequency,
      strata: [],
    },
  };
}

const AUTO_TIER_KEYS = ["head", "mid", "tail"] as const;
const DEFAULT_TIERS = { head: 0.1, mid: 0.3, tail: 0.6 };

/**
 * Stratified draw (Task 3). Strata are drawn in a fixed order — boundary
 * order, then the unknown stratum last — all sharing a single seeded RNG,
 * so the whole draw is one deterministic sequence.
 *
 * Null-frequency policy: queries with frequency === null are excluded from
 * quantile computation and from every frequency stratum; they form the
 * UNKNOWN_STRATUM stratum, drawn only via quota[UNKNOWN_STRATUM]
 * (default 0) with inclusionProb = quota/population like any other stratum.
 */
function drawStratified(
  spec: Extract<SamplingSpec, { method: "stratified" }>,
  frame: LibraryQuery[],
): DrawResult {
  const { strata } = spec;

  // Resolve the ordered frequency-stratum keys and the effective
  // boundaries, validating the spec. Quota keys must name a known stratum
  // (∪ {unknown}) in both modes.
  let keys: string[];
  let boundaries: { key: string; minFreq: number }[];
  if (strata.mode === "auto_quantile") {
    keys = [...AUTO_TIER_KEYS];
    boundaries = []; // computed from the frame's rank cuts below
  } else {
    if (strata.boundaries.length === 0) {
      throw new SamplingError("invalid_spec");
    }
    const seen = new Set<string>();
    for (const b of strata.boundaries) {
      // "unknown" is reserved for the null-frequency stratum; a frequency
      // boundary with that key would make stratum assignment ambiguous.
      if (seen.has(b.key) || b.key === UNKNOWN_STRATUM || !(b.minFreq >= 0)) {
        throw new SamplingError("invalid_spec");
      }
      seen.add(b.key);
    }
    // Boundaries are matched in minFreq-descending order regardless of the
    // order the caller provided them in (sort is stable for tied minFreq).
    boundaries = strata.boundaries
      .slice()
      .sort((a, b) => b.minFreq - a.minFreq);
    keys = boundaries.map((b) => b.key);
  }
  const validQuotaKeys = new Set([...keys, UNKNOWN_STRATUM]);
  for (const key of Object.keys(strata.quota)) {
    if (!validQuotaKeys.has(key)) throw new SamplingError("invalid_spec");
  }
  const quotaOf = (key: string): number => strata.quota[key] ?? 0;

  // Split the frame. Null-frequency queries go straight to the unknown
  // stratum; the rest are sorted into the canonical (frequency desc, id
  // asc) order — for auto_quantile this IS the rank order used for tier
  // assignment, and for manual it makes each stratum's draw independent of
  // the caller's library order.
  const nullFreq: LibraryQuery[] = [];
  const nonNull: LibraryQuery[] = [];
  for (const q of frame) {
    (q.frequency === null ? nullFreq : nonNull).push(q);
  }
  nonNull.sort(
    (a, b) =>
      b.frequency! - a.frequency! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  nullFreq.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Assign every non-null query to exactly one frequency stratum.
  const populations = new Map<string, LibraryQuery[]>();
  if (strata.mode === "auto_quantile") {
    const tiers = strata.tiers ?? DEFAULT_TIERS;
    const n = nonNull.length;
    // Rank-based cuts, never value-based: cumulative tier shares rounded
    // onto the rank axis. Equal-frequency queries straddling a cut are
    // split by rank (id asc), so a cut never has to decide between
    // identical values, and every query gets exactly one stratum. Clamps
    // keep degenerate custom tiers well-defined.
    const cut1 = Math.min(n, Math.max(0, Math.round(n * tiers.head)));
    const cut2 = Math.min(
      n,
      Math.max(cut1, Math.round(n * (tiers.head + tiers.mid))),
    );
    const ranges: [key: string, start: number, end: number][] = [
      ["head", 0, cut1],
      ["mid", cut1, cut2],
      ["tail", cut2, n],
    ];
    for (const [key, start, end] of ranges) {
      populations.set(key, nonNull.slice(start, end));
    }
    boundaries = ranges.map(([key, start, end]) => ({
      key,
      // Archived cut point = the tier's actual minimum frequency (sorted
      // desc, so the last member is the minimum). An empty tier archives
      // the value at its cut — the first frequency that would have entered
      // it — or 0 when no lower frequency exists.
      minFreq:
        end > start
          ? nonNull[end - 1].frequency!
          : start < n
            ? nonNull[start].frequency!
            : 0,
    }));
  } else {
    for (const key of keys) populations.set(key, []);
    for (const q of nonNull) {
      // First boundary (highest minFreq) whose threshold the query meets;
      // anything below the smallest threshold falls into the last stratum.
      const hit =
        boundaries.find((b) => b.minFreq <= q.frequency!) ??
        boundaries[boundaries.length - 1];
      populations.get(hit.key)!.push(q);
    }
  }
  populations.set(UNKNOWN_STRATUM, nullFreq);

  const allKeys = [...keys, UNKNOWN_STRATUM];
  const totalQuota = allKeys.reduce((sum, key) => sum + quotaOf(key), 0);
  if (frame.length === 0 && totalQuota > 0) {
    throw new SamplingError("empty_frame");
  }
  // Quotas are hard requirements: never silently truncate a stratum.
  for (const key of allKeys) {
    if (quotaOf(key) > populations.get(key)!.length) {
      throw new SamplingError("quota_exceeds_population");
    }
  }

  // One RNG for all strata, drawn in the fixed order above: per stratum a
  // partial Fisher–Yates from the head (same scheme as the random method),
  // so quota draws cost quota swaps.
  const rng = mulberry32(spec.seed);
  const members: DrawnMember[] = [];
  for (const key of allKeys) {
    const pool = populations.get(key)!;
    const take = quotaOf(key);
    for (let i = 0; i < take; i++) {
      const j = i + Math.floor(rng() * (pool.length - i));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    for (let i = 0; i < take; i++) {
      members.push({
        queryId: pool[i].id,
        stratum: key,
        inclusionProb: take / pool.length,
      });
    }
  }

  return {
    members,
    stats: {
      frameSize: frame.length,
      excludedNullFrequency: 0,
      strata: allKeys.map((key) => ({
        key,
        population: populations.get(key)!.length,
        quota: quotaOf(key),
      })),
      boundaries,
    },
  };
}
