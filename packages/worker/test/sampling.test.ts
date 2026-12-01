/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it } from "vitest";
import {
  drawSample,
  mulberry32,
  SamplingError,
  type LibraryQuery,
  type SamplingSpec,
} from "../src/judging/sampling";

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

describe("drawSample / placeholders", () => {
  it("throws invalid_spec for stratified until Task 3", () => {
    expectSamplingError(
      () =>
        drawSample(
          {
            method: "stratified",
            seed: 1,
            strata: {
              mode: "auto_quantile",
              quota: { head: 1, mid: 1, tail: 1 },
            },
          },
          makeLibrary(10),
        ),
      "invalid_spec",
    );
  });

  it("throws invalid_spec for pps until Task 4", () => {
    expectSamplingError(
      () => drawSample({ method: "pps", size: 5, seed: 1 }, makeLibrary(10)),
      "invalid_spec",
    );
  });
});
