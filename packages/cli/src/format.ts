import type { RoundMetrics } from "@queryjudge/api-client";

/**
 * CSV cell escaping matching the worker's `csvCell`: quote when the value
 * carries a comma, quote, or line break, doubling inner quotes. Prefix a
 * leading apostrophe when the trimmed value starts with a formula
 * metacharacter (`=`, `+`, `-`, `@`) so spreadsheets treat it as text.
 */
export function csvCell(value: string): string {
  const escaped = /^[=+\-@]/.test(value.trim()) ? `'${value}` : value;
  return /[",\n\r]/.test(escaped) ? `"${escaped.replace(/"/g, '""')}"` : escaped;
}

/** Renders a metric with 3 decimals; a missing value renders empty. */
export function csvNumber(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : value.toFixed(3);
}

/** Pretty-prints a JSON payload with a trailing newline. */
export function formatJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Builds the fixed metrics CSV shape: header, one row per per-query entry, then
 * a final `OVERALL` row. `k` is the single cut-off requested from the API.
 */
export function metricsToCsv(metrics: RoundMetrics, k: number): string {
  const key = String(k);
  const lines = ["query_id,query_text,ndcg_at_k"];
  for (const row of metrics.per_query ?? []) {
    lines.push(
      [
        csvCell(row.query_id),
        csvCell(row.query_text),
        csvNumber(row.ndcg[key]),
      ].join(","),
    );
  }
  lines.push(["OVERALL", "", csvNumber(metrics.overall.ndcg[key])].join(","));
  return `${lines.join("\n")}\n`;
}
