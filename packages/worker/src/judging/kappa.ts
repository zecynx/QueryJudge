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
