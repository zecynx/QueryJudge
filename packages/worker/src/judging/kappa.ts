/**
 * Cohen's Kappa over double-rater grade pairs (M4), using the
 * multi-category marginal formula (Stanford IR book, §8.5):
 *
 *   po    = observed agreement = (# pairs with equal grades) / n
 *   pe    = Σ_c (rater A's share of grade c) × (rater B's share of grade c)
 *   kappa = (po - pe) / (1 - pe)
 *
 * The category set is the union of every grade observed on either side, so
 * marginals are taken over each rater's own grade distribution.
 *
 * Returns null when the statistic is undefined:
 * - fewer than 5 pairs (sample too small — the round-level QC contract), or
 * - pe = 1, i.e. both raters used a single grade for everything, leaving
 *   the chance-corrected agreement 0/0.
 */
export function cohensKappa(pairs: Array<[number, number]>): number | null {
  const n = pairs.length;
  if (n < 5) {
    return null;
  }

  const countA = new Map<number, number>();
  const countB = new Map<number, number>();
  let agreed = 0;
  for (const [a, b] of pairs) {
    countA.set(a, (countA.get(a) ?? 0) + 1);
    countB.set(b, (countB.get(b) ?? 0) + 1);
    if (a === b) {
      agreed++;
    }
  }

  const po = agreed / n;
  const categories = new Set<number>([...countA.keys(), ...countB.keys()]);
  let pe = 0;
  for (const c of categories) {
    pe += ((countA.get(c) ?? 0) / n) * ((countB.get(c) ?? 0) / n);
  }
  if (pe === 1) {
    return null;
  }
  return (po - pe) / (1 - pe);
}

/**
 * Linear-weighted Cohen's Kappa over double-rater grade pairs.
 *
 * The rating scale is assumed to be the integer grades 0..maxGrade. The
 * linear weight for a distance d = |a - b| is:
 *
 *   w(d) = 1 - d / maxGrade
 *
 * Observed weighted agreement and chance-expected weighted agreement are:
 *
 *   po = Σ_i w(|a_i - b_i|) / n
 *   pe = Σ_c Σ_d w(|c - d|) · shareA_c · shareB_d
 *
 * where shareA_c is the proportion of pairs in which rater A assigned grade c.
 * Finally:
 *
 *   kappa = (po - pe) / (1 - pe)
 *
 * Returns null when the statistic is undefined:
 * - fewer than 5 pairs (sample too small), or
 * - pe = 1, leaving the chance-corrected agreement 0/0.
 */
export function weightedCohensKappa(
  pairs: Array<[number, number]>,
  maxGrade: number,
): number | null {
  const n = pairs.length;
  if (n < 5 || maxGrade <= 0) {
    return null;
  }

  const countA = new Map<number, number>();
  const countB = new Map<number, number>();
  let weightedAgree = 0;
  for (const [a, b] of pairs) {
    countA.set(a, (countA.get(a) ?? 0) + 1);
    countB.set(b, (countB.get(b) ?? 0) + 1);
    weightedAgree += 1 - Math.abs(a - b) / maxGrade;
  }

  const po = weightedAgree / n;
  let pe = 0;
  for (let c = 0; c <= maxGrade; c++) {
    const shareA = (countA.get(c) ?? 0) / n;
    if (shareA === 0) continue;
    for (let d = 0; d <= maxGrade; d++) {
      const shareB = (countB.get(d) ?? 0) / n;
      if (shareB === 0) continue;
      const weight = 1 - Math.abs(c - d) / maxGrade;
      pe += weight * shareA * shareB;
    }
  }

  if (pe === 1) {
    return null;
  }
  return (po - pe) / (1 - pe);
}
