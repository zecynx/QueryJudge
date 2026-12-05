/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it } from "vitest";
import { cohensKappa, weightedCohensKappa } from "@queryjudge/core/judging/kappa";

describe("weightedCohensKappa", () => {
  it("returns 1 for perfect agreement on mixed grades", () => {
    const pairs: Array<[number, number]> = [
      [1, 1],
      [2, 2],
      [3, 3],
      [1, 1],
      [2, 2],
    ];
    expect(weightedCohensKappa(pairs, 3)).toBe(1);
  });

  it("gives more credit for adjacent than cross-grade disagreements", () => {
    // Same number of agreements (3/5) and disagreements (2/5), but one
    // sample has adjacent disagreements and the other has cross-grade.
    const adjacent: Array<[number, number]> = [
      [0, 0],
      [1, 1],
      [2, 2],
      [1, 2],
      [2, 1],
    ];
    const crossGrade: Array<[number, number]> = [
      [0, 0],
      [1, 1],
      [2, 2],
      [0, 3],
      [3, 0],
    ];
    const adjacentKappa = weightedCohensKappa(adjacent, 3);
    const crossGradeKappa = weightedCohensKappa(crossGrade, 3);
    expect(adjacentKappa).not.toBeNull();
    expect(crossGradeKappa).not.toBeNull();
    expect(adjacentKappa!).toBeGreaterThan(crossGradeKappa!);
  });

  it("returns null with fewer than 5 pairs", () => {
    expect(weightedCohensKappa([], 3)).toBeNull();
    expect(
      weightedCohensKappa(
        [
          [1, 1],
          [2, 2],
          [3, 3],
          [1, 1],
        ],
        3,
      ),
    ).toBeNull();
  });

  it("returns null when pe = 1 (both raters use a single grade)", () => {
    const pairs: Array<[number, number]> = [
      [2, 2],
      [2, 2],
      [2, 2],
      [2, 2],
      [2, 2],
    ];
    expect(weightedCohensKappa(pairs, 3)).toBeNull();
  });

  it("has the same sign as cohensKappa on the same distribution", () => {
    const pairs: Array<[number, number]> = [
      [1, 1],
      [1, 1],
      [1, 2],
      [2, 2],
      [2, 2],
      [2, 3],
      [3, 3],
      [3, 3],
      [3, 4],
      [4, 4],
    ];
    const weighted = weightedCohensKappa(pairs, 4);
    const unweighted = cohensKappa(pairs);
    expect(weighted).not.toBeNull();
    expect(unweighted).not.toBeNull();
    expect((weighted! > 0) === (unweighted! > 0)).toBe(true);
  });

  it("matches a hand-computed linear-weighted value", () => {
    // maxGrade = 2, pairs: four exact and one off-by-1.
    // po = (4*1 + 1*(1/2)) / 5 = 4.5/5 = 0.9
    // A marginals: 0→2, 1→2, 2→1; B marginals: 0→2, 1→1, 2→2.
    // pe = sum_c,d (1 - |c-d|/2) * (countA_c/5) * (countB_d/5)
    // c=0,d=0: 1 * 0.4 * 0.4 = 0.16
    // c=0,d=1: 0.5 * 0.4 * 0.2 = 0.04
    // c=0,d=2: 0 * 0.4 * 0.4 = 0
    // c=1,d=0: 0.5 * 0.4 * 0.4 = 0.08
    // c=1,d=1: 1 * 0.4 * 0.2 = 0.08
    // c=1,d=2: 0.5 * 0.4 * 0.4 = 0.08
    // c=2,d=0: 0 * 0.2 * 0.4 = 0
    // c=2,d=1: 0.5 * 0.2 * 0.2 = 0.02
    // c=2,d=2: 1 * 0.2 * 0.4 = 0.08
    // pe = 0.54
    // kappa = (0.9 - 0.54) / (1 - 0.54) = 0.36 / 0.46 ≈ 0.7826
    const pairs: Array<[number, number]> = [
      [0, 0],
      [0, 0],
      [1, 1],
      [1, 2],
      [2, 2],
    ];
    expect(weightedCohensKappa(pairs, 2)).toBeCloseTo(0.7826, 4);
  });
});
