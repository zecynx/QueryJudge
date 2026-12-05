/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it } from "vitest";
import {
  drawSample,
  mulberry32,
  SamplingError,
  UNKNOWN_STRATUM,
  type DrawnMember,
  type LibraryQuery,
  type SamplingSpec,
} from "@queryjudge/core/judging/sampling";

function makeLibrary(n: number): LibraryQuery[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    frequency: i + 1,
    category: null,
    queryType: null,
  }));
}

/** Asserts that fn throws a SamplingError with the given code. */
function expectSamplingError(fn: () => void, code: SamplingError["code"]) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SamplingError);
    expect((err as SamplingError).code).toBe(code);
    return;
  }
  expect.unreachable(`expected SamplingError(${code})`);
}

describe("mulberry32", () => {
  it("produces the same sequence for the same seed", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const seqA = Array.from({ length: 10 }, () => a());
    const seqB = Array.from({ length: 10 }, () => b());
    expect(seqA).toEqual(seqB);
  });

  it("produces values in [0, 1)", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("produces different sequences for different seeds", () => {
    const a = mulberry32(42);
    const b = mulberry32(43);
    const seqA = Array.from({ length: 10 }, () => a());
    const seqB = Array.from({ length: 10 }, () => b());
    expect(seqA).not.toEqual(seqB);
  });
});

describe("drawSample / random", () => {
  const library = makeLibrary(1000);
  const spec: SamplingSpec = { method: "random", size: 100, seed: 42 };

  it("draws the requested number of unique members with uniform inclusionProb", () => {
    const result = drawSample(spec, library);
    expect(result.members).toHaveLength(100);
    const ids = result.members.map((m) => m.queryId);
    expect(new Set(ids).size).toBe(100);
    const libraryIds = new Set(library.map((q) => q.id));
    for (const m of result.members) {
      expect(libraryIds.has(m.queryId)).toBe(true);
      expect(m.stratum).toBeNull();
      expect(m.inclusionProb).toBe(0.1); // 100 / 1000
    }
  });

  it("reports random-draw stats", () => {
    const { stats } = drawSample(spec, library);
    expect(stats.frameSize).toBe(1000);
    expect(stats.excludedNullFrequency).toBe(0);
    expect(stats.strata).toEqual([]);
  });

  it("is deterministic: same spec + seed + library yields identical members", () => {
    const first = drawSample(spec, library);
    const second = drawSample(spec, library);
    expect(second.members).toEqual(first.members);
  });

  it("yields a different draw for a different seed", () => {
    const a = drawSample(spec, library);
    const b = drawSample({ ...spec, seed: 43 }, library);
    expect(b.members).not.toEqual(a.members);
  });

  it("takes the whole frame when size >= frame.length", () => {
    const small = makeLibrary(5);
    const result = drawSample({ method: "random", size: 10, seed: 7 }, small);
    expect(result.members).toHaveLength(5);
    expect(new Set(result.members.map((m) => m.queryId))).toEqual(
      new Set(small.map((q) => q.id)),
    );
    for (const m of result.members) {
      expect(m.inclusionProb).toBe(1);
    }
  });

  it("applies filters by exact match before drawing", () => {
    const mixed: LibraryQuery[] = [
      { id: "a1", frequency: 1, category: "A", queryType: "nav" },
      { id: "a2", frequency: 2, category: "A", queryType: "info" },
      { id: "b1", frequency: 3, category: "B", queryType: "nav" },
      { id: "n1", frequency: 4, category: null, queryType: "nav" },
    ];
    const byCategory = drawSample(
      { method: "random", size: 10, seed: 1, filters: { category: "A" } },
      mixed,
    );
    expect(byCategory.members.map((m) => m.queryId).sort()).toEqual([
      "a1",
      "a2",
    ]);
    expect(byCategory.stats.frameSize).toBe(2);

    const combined = drawSample(
      {
        method: "random",
        size: 10,
        seed: 1,
        filters: { category: "A", queryType: "nav" },
      },
      mixed,
    );
    expect(combined.members.map((m) => m.queryId)).toEqual(["a1"]);
  });

  it("throws empty_frame when the filtered frame is empty and size > 0", () => {
    expectSamplingError(
      () =>
        drawSample(
          { method: "random", size: 10, seed: 1, filters: { category: "Z" } },
          makeLibrary(100),
        ),
      "empty_frame",
    );
    expectSamplingError(
      () => drawSample({ method: "random", size: 10, seed: 1 }, []),
      "empty_frame",
    );
  });

  it("does not throw empty_frame when size is 0 and the frame is empty", () => {
    const result = drawSample({ method: "random", size: 0, seed: 1 }, []);
    expect(result.members).toEqual([]);
    expect(result.stats).toEqual({
      frameSize: 0,
      excludedNullFrequency: 0,
      strata: [],
    });
  });
});

describe("drawSample / stratified / auto_quantile", () => {
  // 100 non-null queries with frequency 1..100 (ids fq1..fq100) plus 30
  // null-frequency queries (ids nq0..nq29).
  const nonNullLib: LibraryQuery[] = Array.from({ length: 100 }, (_, i) => ({
    id: `fq${i + 1}`,
    frequency: i + 1,
    category: null,
    queryType: null,
  }));
  const nullLib: LibraryQuery[] = Array.from({ length: 30 }, (_, i) => ({
    id: `nq${i}`,
    frequency: null,
    category: null,
    queryType: null,
  }));
  const mixedLib = [...nonNullLib, ...nullLib];
  const autoSpec: SamplingSpec = {
    method: "stratified",
    seed: 42,
    strata: {
      mode: "auto_quantile",
      quota: { head: 5, mid: 10, tail: 20 },
    },
  };

  it("computes quantile boundaries from non-null frequencies only", () => {
    const withNulls = drawSample(autoSpec, mixedLib);
    const withoutNulls = drawSample(autoSpec, nonNullLib);
    // The 30 null-frequency queries must not shift the cut points.
    expect(withNulls.stats.boundaries).toEqual(withoutNulls.stats.boundaries);
    // Default tiers {head:0.1, mid:0.3, tail:0.6} over 100 queries cut the
    // ranks at 10/40; minFreq archives each tier's actual minimum frequency.
    expect(withNulls.stats.boundaries).toEqual([
      { key: "head", minFreq: 91 },
      { key: "mid", minFreq: 61 },
      { key: "tail", minFreq: 1 },
    ]);
  });

  it("assigns every null-frequency query exclusively to the unknown stratum", () => {
    const result = drawSample(
      {
        method: "stratified",
        seed: 42,
        strata: {
          mode: "auto_quantile",
          quota: { head: 0, mid: 0, tail: 0, unknown: 30 },
        },
      },
      mixedLib,
    );
    expect(result.members).toHaveLength(30);
    expect(new Set(result.members.map((m) => m.queryId))).toEqual(
      new Set(nullLib.map((q) => q.id)),
    );
    for (const m of result.members) {
      expect(m.stratum).toBe(UNKNOWN_STRATUM);
      expect(m.inclusionProb).toBe(1); // 30 / 30
    }
    // Frequency strata keep their populations; nothing was drawn from them.
    expect(result.stats.strata).toEqual([
      { key: "head", population: 10, quota: 0 },
      { key: "mid", population: 30, quota: 0 },
      { key: "tail", population: 60, quota: 0 },
      { key: "unknown", population: 30, quota: 30 },
    ]);
  });

  it("draws exactly each stratum's quota with inclusionProb = quota/population", () => {
    const { members, stats } = drawSample(autoSpec, mixedLib);
    expect(members).toHaveLength(35);
    const byStratum = new Map<string, DrawnMember[]>();
    for (const m of members) {
      const list = byStratum.get(m.stratum!) ?? [];
      list.push(m);
      byStratum.set(m.stratum!, list);
    }
    expect(byStratum.get("head")).toHaveLength(5);
    expect(byStratum.get("mid")).toHaveLength(10);
    expect(byStratum.get("tail")).toHaveLength(20);
    expect(byStratum.has(UNKNOWN_STRATUM)).toBe(false);
    for (const m of byStratum.get("head")!) {
      expect(m.inclusionProb).toBe(0.5); // 5 / 10
    }
    for (const m of byStratum.get("mid")!) {
      expect(m.inclusionProb).toBe(10 / 30);
    }
    for (const m of byStratum.get("tail")!) {
      expect(m.inclusionProb).toBe(20 / 60);
    }
    expect(stats.frameSize).toBe(130);
    expect(stats.excludedNullFrequency).toBe(0);
    expect(stats.strata).toEqual([
      { key: "head", population: 10, quota: 5 },
      { key: "mid", population: 30, quota: 10 },
      { key: "tail", population: 60, quota: 20 },
      { key: "unknown", population: 30, quota: 0 },
    ]);
  });

  it("is deterministic: same seed yields identical members, in any library order", () => {
    const first = drawSample(autoSpec, mixedLib);
    const second = drawSample(autoSpec, mixedLib);
    expect(second.members).toEqual(first.members);
    // Canonical in-stratum ordering makes the draw independent of the
    // caller's library order.
    const reordered = [...nullLib].reverse().concat([...nonNullLib].reverse());
    expect(drawSample(autoSpec, reordered).members).toEqual(first.members);
  });

  it("throws quota_exceeds_population when a stratum quota exceeds its population", () => {
    expectSamplingError(
      () =>
        drawSample(
          {
            method: "stratified",
            seed: 42,
            strata: { mode: "auto_quantile", quota: { head: 11 } },
          },
          mixedLib,
        ),
      "quota_exceeds_population",
    );
    expectSamplingError(
      () =>
        drawSample(
          {
            method: "stratified",
            seed: 42,
            strata: { mode: "auto_quantile", quota: { unknown: 31 } },
          },
          mixedLib,
        ),
      "quota_exceeds_population",
    );
  });

  it("rejects quota keys outside head/mid/tail/unknown with invalid_spec", () => {
    expectSamplingError(
      () =>
        drawSample(
          {
            method: "stratified",
            seed: 42,
            strata: { mode: "auto_quantile", quota: { head: 1, vip: 2 } },
          },
          mixedLib,
        ),
      "invalid_spec",
    );
  });

  it("assigns tiers by rank, not by frequency value", () => {
    const tied: LibraryQuery[] = [10, 10, 10, 5, 5].map((frequency, i) => ({
      id: `t${i}`,
      frequency,
      category: null,
      queryType: null,
    }));
    // cut1 = round(5 * 0.4) = 2, cut2 = round(5 * 0.6) = 3: ranks 1-2 head,
    // rank 3 mid, ranks 4-5 tail. t2 shares frequency 10 with the head
    // members but lands in mid by rank (id asc breaks the frequency tie).
    const result = drawSample(
      {
        method: "stratified",
        seed: 1,
        strata: {
          mode: "auto_quantile",
          tiers: { head: 0.4, mid: 0.2, tail: 0.4 },
          quota: { head: 2, mid: 1, tail: 2 },
        },
      },
      tied,
    );
    const stratumOf = new Map(result.members.map((m) => [m.queryId, m.stratum]));
    expect(stratumOf.get("t0")).toBe("head");
    expect(stratumOf.get("t1")).toBe("head");
    expect(stratumOf.get("t2")).toBe("mid");
    expect(stratumOf.get("t3")).toBe("tail");
    expect(stratumOf.get("t4")).toBe("tail");
    expect(result.stats.boundaries).toEqual([
      { key: "head", minFreq: 10 },
      { key: "mid", minFreq: 10 },
      { key: "tail", minFreq: 5 },
    ]);
  });
});

describe("drawSample / stratified / manual", () => {
  const manualLib: LibraryQuery[] = [
    { id: "q100", frequency: 100, category: null, queryType: null },
    { id: "q80", frequency: 80, category: null, queryType: null },
    { id: "q50", frequency: 50, category: null, queryType: null },
    { id: "q10", frequency: 10, category: null, queryType: null },
    { id: "q9", frequency: 9, category: null, queryType: null },
    { id: "q0", frequency: 0, category: null, queryType: null },
    { id: "qn", frequency: null, category: null, queryType: null },
  ];
  const manualSpec: SamplingSpec = {
    method: "stratified",
    seed: 7,
    strata: {
      mode: "manual",
      boundaries: [
        { key: "vip", minFreq: 80 },
        { key: "regular", minFreq: 10 },
      ],
      quota: { vip: 2, regular: 4, unknown: 1 },
    },
  };

  it("assigns each query to the first matching boundary, below-smallest to the last stratum", () => {
    const { members, stats } = drawSample(manualSpec, manualLib);
    const stratumOf = new Map(members.map((m) => [m.queryId, m.stratum]));
    expect(stratumOf.get("q100")).toBe("vip");
    expect(stratumOf.get("q80")).toBe("vip");
    expect(stratumOf.get("q50")).toBe("regular");
    expect(stratumOf.get("q10")).toBe("regular");
    // Below the smallest boundary (minFreq 10): falls into the last stratum.
    expect(stratumOf.get("q9")).toBe("regular");
    expect(stratumOf.get("q0")).toBe("regular");
    expect(stratumOf.get("qn")).toBe(UNKNOWN_STRATUM);
    expect(stats.strata).toEqual([
      { key: "vip", population: 2, quota: 2 },
      { key: "regular", population: 4, quota: 4 },
      { key: "unknown", population: 1, quota: 1 },
    ]);
    // The effective (desc-sorted) boundaries are archived on the stats.
    expect(stats.boundaries).toEqual([
      { key: "vip", minFreq: 80 },
      { key: "regular", minFreq: 10 },
    ]);
  });

  it("sorts boundaries by minFreq desc before assigning", () => {
    const reversed: SamplingSpec = {
      method: "stratified",
      seed: 7,
      strata: {
        mode: "manual",
        boundaries: [
          { key: "regular", minFreq: 10 },
          { key: "vip", minFreq: 80 },
        ],
        quota: { vip: 2, regular: 4, unknown: 1 },
      },
    };
    expect(drawSample(reversed, manualLib)).toEqual(
      drawSample(manualSpec, manualLib),
    );
  });

  it("omits null-frequency queries when quota.unknown is absent", () => {
    const spec: SamplingSpec = {
      method: "stratified",
      seed: 7,
      strata: {
        mode: "manual",
        boundaries: [
          { key: "vip", minFreq: 80 },
          { key: "regular", minFreq: 10 },
        ],
        quota: { vip: 2, regular: 4 },
      },
    };
    const { members, stats } = drawSample(spec, manualLib);
    expect(members.some((m) => m.queryId === "qn")).toBe(false);
    expect(stats.strata.find((s) => s.key === UNKNOWN_STRATUM)).toEqual({
      key: UNKNOWN_STRATUM,
      population: 1,
      quota: 0,
    });
  });

  it("rejects invalid manual specs with invalid_spec", () => {
    const invalid: SamplingSpec[] = [
      // boundaries must be non-empty
      {
        method: "stratified",
        seed: 7,
        strata: { mode: "manual", boundaries: [], quota: { unknown: 1 } },
      },
      // boundary keys must be unique
      {
        method: "stratified",
        seed: 7,
        strata: {
          mode: "manual",
          boundaries: [
            { key: "a", minFreq: 5 },
            { key: "a", minFreq: 1 },
          ],
          quota: {},
        },
      },
      // minFreq must be >= 0
      {
        method: "stratified",
        seed: 7,
        strata: {
          mode: "manual",
          boundaries: [{ key: "a", minFreq: -1 }],
          quota: {},
        },
      },
      // quota keys must be a subset of the boundary keys ∪ {unknown}
      {
        method: "stratified",
        seed: 7,
        strata: {
          mode: "manual",
          boundaries: [{ key: "a", minFreq: 1 }],
          quota: { head: 1 },
        },
      },
      // a boundary may not claim the reserved unknown stratum key
      {
        method: "stratified",
        seed: 7,
        strata: {
          mode: "manual",
          boundaries: [{ key: "unknown", minFreq: 1 }],
          quota: {},
        },
      },
    ];
    for (const spec of invalid) {
      expectSamplingError(() => drawSample(spec, manualLib), "invalid_spec");
    }
  });

  it("throws empty_frame only when the frame is empty and some quota > 0", () => {
    expectSamplingError(() => drawSample(manualSpec, []), "empty_frame");
    const result = drawSample(
      {
        method: "stratified",
        seed: 7,
        strata: {
          mode: "manual",
          boundaries: [{ key: "a", minFreq: 0 }],
          quota: {},
        },
      },
      [],
    );
    expect(result.members).toEqual([]);
    expect(result.stats.frameSize).toBe(0);
  });
});

describe("drawSample / pps", () => {
  function makePpsLibrary(
    entries: [id: string, frequency: number | null][],
  ): LibraryQuery[] {
    return entries.map(([id, frequency]) => ({
      id,
      frequency,
      category: null,
      queryType: null,
    }));
  }

  it("excludes null- and zero-frequency queries and counts both in excludedNullFrequency", () => {
    const library = makePpsLibrary([
      ...Array.from({ length: 5 }, (_, i): [string, number] => [`p${i}`, (i + 1) * 10]),
      ...Array.from({ length: 3 }, (_, i): [string, null] => [`n${i}`, null]),
      ...Array.from({ length: 2 }, (_, i): [string, number] => [`z${i}`, 0]),
    ]);
    const result = drawSample({ method: "pps", size: 3, seed: 42 }, library);
    expect(result.stats.frameSize).toBe(10);
    expect(result.stats.excludedNullFrequency).toBe(5);
    expect(result.stats.strata).toEqual([]);
    expect(result.members).toHaveLength(3);
    const eligibleIds = new Set(["p0", "p1", "p2", "p3", "p4"]);
    for (const m of result.members) {
      expect(eligibleIds.has(m.queryId)).toBe(true);
      expect(m.stratum).toBeNull();
    }
  });

  it("draws the high-frequency group more often than the low-frequency group", () => {
    // 50 queries at frequency 1000 vs 50 at frequency 1, drawing 50: the
    // expected split is ~50/0, so the fixed seed makes high > low a
    // deterministic assertion, not a statistical flake.
    const library = makePpsLibrary([
      ...Array.from({ length: 50 }, (_, i): [string, number] => [`high${i}`, 1000]),
      ...Array.from({ length: 50 }, (_, i): [string, number] => [`low${i}`, 1]),
    ]);
    const result = drawSample({ method: "pps", size: 50, seed: 42 }, library);
    expect(result.members).toHaveLength(50);
    const high = result.members.filter((m) =>
      m.queryId.startsWith("high"),
    ).length;
    const low = result.members.filter((m) => m.queryId.startsWith("low")).length;
    expect(high).toBeGreaterThan(low);
  });

  it("computes inclusionProb = min(1, size * frequency / Σf) over all eligible queries", () => {
    const library = makePpsLibrary([
      ["f10", 10],
      ["f20", 20],
      ["f30", 30],
      ["f40", 40],
    ]);
    // Σf = 100, size = 2: expected probs 0.2 / 0.4 / 0.6 / 0.8.
    const expected: Record<string, number> = {
      f10: 0.2,
      f20: 0.4,
      f30: 0.6,
      f40: 0.8,
    };
    const result = drawSample({ method: "pps", size: 2, seed: 42 }, library);
    expect(result.members).toHaveLength(2);
    for (const m of result.members) {
      expect(m.inclusionProb).toBe(expected[m.queryId]);
    }
  });

  it("caps inclusionProb at 1", () => {
    const library = makePpsLibrary([
      ["big", 100],
      ["s1", 1],
      ["s2", 1],
      ["s3", 1],
    ]);
    // size 3 < eligible 4, so the formula applies; "big" is certainly drawn
    // and 3 * 100 / 103 > 1 must cap to exactly 1.
    const result = drawSample({ method: "pps", size: 3, seed: 42 }, library);
    const big = result.members.find((m) => m.queryId === "big");
    expect(big).toBeDefined();
    expect(big!.inclusionProb).toBe(1);
    for (const m of result.members) {
      if (m.queryId !== "big") {
        expect(m.inclusionProb).toBeCloseTo(3 / 103, 12);
      }
    }
  });

  it("is deterministic: same spec + seed + library yields identical members", () => {
    const library = makeLibrary(100);
    const spec: SamplingSpec = { method: "pps", size: 20, seed: 42 };
    const first = drawSample(spec, library);
    const second = drawSample(spec, library);
    expect(second.members).toEqual(first.members);
  });

  it("draws every eligible query with inclusionProb exactly 1 when size >= eligible count", () => {
    const library = makePpsLibrary([
      ...Array.from({ length: 5 }, (_, i): [string, number] => [`p${i}`, i + 1]),
      ["n0", null],
      ["z0", 0],
    ]);
    for (const size of [5, 50]) {
      const result = drawSample({ method: "pps", size, seed: 42 }, library);
      expect(result.members).toHaveLength(5);
      expect(new Set(result.members.map((m) => m.queryId))).toEqual(
        new Set(["p0", "p1", "p2", "p3", "p4"]),
      );
      for (const m of result.members) {
        expect(m.inclusionProb).toBe(1);
      }
    }
  });

  it("throws empty_frame when no eligible query exists and size > 0", () => {
    expectSamplingError(
      () => drawSample({ method: "pps", size: 5, seed: 1 }, []),
      "empty_frame",
    );
    // A frame with only null/zero frequencies has nothing to PPS-draw from.
    expectSamplingError(
      () =>
        drawSample(
          { method: "pps", size: 5, seed: 1 },
          makePpsLibrary([
            ["n0", null],
            ["z0", 0],
          ]),
        ),
      "empty_frame",
    );
  });
});
