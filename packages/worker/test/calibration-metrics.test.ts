/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it } from "vitest";
import { computeEce, perGradeAccuracy } from "@queryjudge/core/llm/calibration-metrics";

describe("computeEce", () => {
  it("returns ~0 for a perfectly calibrated confidence bucket", () => {
    // Ten items all at confidence 0.1, one of which is correct:
    // bucket mean confidence 0.1, bucket accuracy 0.1 → ECE 0.
    const items = [
      ...Array.from({ length: 9 }, () => ({ confidence: 0.1, correct: 0 })),
      { confidence: 0.1, correct: 1 },
    ];
    expect(computeEce(items)).toBeCloseTo(0, 12);
  });

  it("reports a large error for overconfident wrong answers", () => {
    // Ten wrong answers all at confidence 0.9: accuracy 0 vs mean 0.9.
    const items = Array.from({ length: 10 }, () => ({
      confidence: 0.9,
      correct: 0,
    }));
    const ece = computeEce(items);
    expect(ece).not.toBeNull();
    expect(ece!).toBeCloseTo(0.9, 12);
    expect(ece!).toBeGreaterThan(0.15);
  });

  it("matches a hand-computed equal-width bucket value", () => {
    // Three wrong answers at 0.05 (bucket 0) and one correct at 0.95
    // (bucket 9): ECE = 3/4 * |0 - 0.05| + 1/4 * |1 - 0.95| = 0.05.
    const items = [
      { confidence: 0.05, correct: 0 },
      { confidence: 0.05, correct: 0 },
      { confidence: 0.05, correct: 0 },
      { confidence: 0.95, correct: 1 },
    ];
    expect(computeEce(items)).toBeCloseTo(0.05, 12);
  });

  it("returns null when confidence coverage is below 50%", () => {
    const items = [
      ...Array.from({ length: 4 }, () => ({ confidence: 0.1, correct: 1 })),
      ...Array.from({ length: 6 }, () => ({ confidence: null, correct: 0 })),
    ];
    expect(computeEce(items)).toBeNull();
  });

  it("computes at exactly 50% coverage", () => {
    const items = [
      ...Array.from({ length: 5 }, () => ({ confidence: 0.1, correct: 1 })),
      ...Array.from({ length: 5 }, () => ({ confidence: null, correct: 0 })),
    ];
    // Valid bucket: mean confidence 0.1, accuracy 1 → ECE 0.9.
    expect(computeEce(items)).toBeCloseTo(0.9, 12);
  });

  it("returns null without any confidence data", () => {
    expect(computeEce([])).toBeNull();
    expect(
      computeEce(
        Array.from({ length: 5 }, () => ({ confidence: null, correct: 1 })),
      ),
    ).toBeNull();
  });

  it("ignores items whose correct value is null", () => {
    // Three valid wrong answers at 0.9 plus two failed items without an
    // answer: only the valid items participate (coverage 3/5 = 60%).
    const items = [
      { confidence: 0.9, correct: 0 },
      { confidence: 0.9, correct: 0 },
      { confidence: 0.9, correct: 0 },
      { confidence: 0.9, correct: null },
      { confidence: null, correct: null },
    ];
    expect(computeEce(items)).toBeCloseTo(0.9, 12);
  });

  it("supports a custom bucket count", () => {
    // Two buckets [0, 0.5) and [0.5, 1]: each deviates by 0.8 and holds
    // half the mass → ECE 0.8.
    const items = [
      { confidence: 0.2, correct: 1 },
      { confidence: 0.8, correct: 0 },
    ];
    expect(computeEce(items, 2)).toBeCloseTo(0.8, 12);
  });

  it("puts confidence 1 in the last bucket", () => {
    const items = Array.from({ length: 5 }, () => ({
      confidence: 1,
      correct: 0,
    }));
    expect(computeEce(items)).toBeCloseTo(1, 12);
  });
});

describe("perGradeAccuracy", () => {
  it("counts each expected grade and excludes items without an llm answer", () => {
    const items = [
      { expectedGrade: 0, correct: 1 },
      { expectedGrade: 0, correct: 0 },
      { expectedGrade: 1, correct: 1 },
      { expectedGrade: 2, correct: null },
      { expectedGrade: 2, correct: null },
      { expectedGrade: 3, correct: 0 },
    ];
    expect(perGradeAccuracy(items)).toEqual([
      { grade: 0, total: 2, correct: 1, accuracy: 0.5 },
      { grade: 1, total: 1, correct: 1, accuracy: 1 },
      { grade: 3, total: 1, correct: 0, accuracy: 0 },
    ]);
  });

  it("returns an empty array for no items", () => {
    expect(perGradeAccuracy([])).toEqual([]);
  });
});
