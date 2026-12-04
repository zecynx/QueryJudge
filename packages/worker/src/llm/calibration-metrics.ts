// Calibration metrics for LLM judging (M9).
//
// A calibration run compares a model's grades against the project's golden
// answers. Its run-level summary — weighted kappa, expected calibration error
// and the confidence gate — is the one documented exception to the
// compute-on-read rule: the values are derived once when the run completes
// and stored on llm_calibration_runs (the routing path reads the gate on
// every primary vote, so it cannot afford a full recalculation there).
//
// ECE follows the standard binned definition: confidence is split into
// equal-width buckets, and each bucket contributes its share of the items
// times the gap between its accuracy and its mean confidence.

/** Maximum ECE at which the confidence trigger stays enabled. Initial
 *  default; the spec allows tuning it against real calibration data. */
export const CONFIDENCE_GATE_MAX_ECE = 0.15;

/** Expected calibration error over the items that carry both a model
 *  confidence and a correctness bit (failed items have neither).
 *
 *  - buckets are equal width: [0, 1/bucketCount), …, [(n-1)/n, 1];
 *  - ECE = Σ_b (|b| / n) · |accuracy_b − meanConfidence_b|, where n is the
 *    number of valid items;
 *  - returns null when no item is valid or when confidence coverage
 *    (valid / total) is below 50% — too few confident answers to trust the
 *    estimate.
 */
export function computeEce(
  items: Array<{ confidence: number | null; correct: number | null }>,
  bucketCount = 10,
): number | null {
  const total = items.length;
  if (total === 0 || bucketCount <= 0) return null;

  const buckets = Array.from({ length: bucketCount }, () => ({
    count: 0,
    correct: 0,
    confidenceSum: 0,
  }));
  let valid = 0;
  for (const item of items) {
    if (item.confidence === null || item.correct === null) continue;
    valid += 1;
    // Clamp defensively: a confidence outside [0, 1] is not expected from the
    // provider contract, but old/hand-edited rows must not crash the run.
    const index = Math.min(
      bucketCount - 1,
      Math.max(0, Math.floor(item.confidence * bucketCount)),
    );
    const bucket = buckets[index];
    bucket.count += 1;
    bucket.correct += item.correct === 1 ? 1 : 0;
    bucket.confidenceSum += item.confidence;
  }
  if (valid === 0 || valid / total < 0.5) return null;

  let ece = 0;
  for (const bucket of buckets) {
    if (bucket.count === 0) continue;
    const accuracy = bucket.correct / bucket.count;
    const meanConfidence = bucket.confidenceSum / bucket.count;
    ece += (bucket.count / valid) * Math.abs(accuracy - meanConfidence);
  }
  return ece;
}

/** Per-expected-grade accuracy for the calibration detail report. Items
 *  without a model answer (failed items, null correct) are excluded: a
 *  provider failure must not count as a wrong grade. Grades are returned in
 *  ascending order; a grade with no answered items does not appear. */
export function perGradeAccuracy(
  items: Array<{ expectedGrade: number; correct: number | null }>,
): Array<{
  grade: number;
  total: number;
  correct: number;
  accuracy: number | null;
}> {
  const byGrade = new Map<number, { total: number; correct: number }>();
  for (const item of items) {
    if (item.correct === null) continue;
    const entry = byGrade.get(item.expectedGrade) ?? { total: 0, correct: 0 };
    entry.total += 1;
    if (item.correct === 1) entry.correct += 1;
    byGrade.set(item.expectedGrade, entry);
  }
  return [...byGrade.entries()]
    .sort(([a], [b]) => a - b)
    .map(([grade, entry]) => ({
      grade,
      total: entry.total,
      correct: entry.correct,
      accuracy: entry.total === 0 ? null : entry.correct / entry.total,
    }));
}
