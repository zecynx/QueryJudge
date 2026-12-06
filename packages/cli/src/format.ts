import type { RoundMetrics } from "@queryjudge/api-client";
import { RuntimeError } from "./errors.js";

const PRE_2_5_HINT =
  "服务端可能早于 2.5.0，升级或设置 QUERYJUDGE_API_PREFIX=/api。";

/** Shared hint for a metrics response that predates the 2.5.0 API. */
export { PRE_2_5_HINT };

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
 *
 * A missing `per_query` means the server ignored `?per_query=1` (pre-2.5.0), and
 * a row without the requested cut-off means the server ignored `?k=`. Both would
 * otherwise produce a blank table, so they are runtime errors.
 */
export function metricsToCsv(metrics: RoundMetrics, k: number): string {
  const key = String(k);
  if (metrics.per_query === undefined) {
    throw new RuntimeError(`metrics 响应缺少 per_query，无法导出 CSV；${PRE_2_5_HINT}`);
  }

  const lines = ["query_id,query_text,ndcg_at_k"];
  for (const row of metrics.per_query) {
    const ndcg = row.ndcg[key];
    if (ndcg === undefined) {
      throw new RuntimeError(
        `per-query ${row.query_id} 缺少 k=${key} 的 NDCG；${PRE_2_5_HINT}`,
      );
    }
    lines.push(
      [
        csvCell(row.query_id),
        csvCell(row.query_text),
        csvNumber(ndcg),
      ].join(","),
    );
  }
  lines.push(["OVERALL", "", csvNumber(metrics.overall.ndcg[key])].join(","));
  return `${lines.join("\n")}\n`;
}
