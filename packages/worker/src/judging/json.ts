/** Parses a JSON-text column (e.g. product_snapshots.attrs) into its value.
 * Returns null when the column is absent/empty or holds malformed JSON, so
 * API payloads never leak raw strings where clients expect objects. */
export function jsonColumn(raw: string | null): unknown {
  if (raw === null) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
