/**
 * Frontend-only preview parsing for the round-create wizard (Task 8).
 *
 * This is a deliberately simplified re-implementation of the backend parser
 * (`packages/worker/src/judging/parse.ts`). It exists ONLY to show preview
 * counts (recognized rows / matched / unmatched queries) before the admin
 * confirms the import. The backend `POST /api/rounds/:id/import-results`
 * response is authoritative; any discrepancy here is cosmetic and never
 * affects what gets imported.
 */

export type PreviewFormat = "csv" | "jsonl";

export type PreviewRow = Record<string, string>;

export interface PreviewStats {
  parsedRows: number;
  matchedQueries: number;
  unmatchedQueries: number;
  invalidRows: number;
  unmatchedSamples: string[];
}

const MAX_SAMPLES = 20;

/** Mirrors the backend `normalizeQueryText` so preview matching lines up
 * with the library hashes computed at query-import time. */
export function normalizeQueryText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Simplified CSV: first line is the header; supports quoted fields,
 * escaped quotes and embedded commas/newlines (same subset as the backend,
 * but written independently — do not share implementation). */
function parseCsvPreview(content: string): PreviewRow[] {
  const matrix: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;

  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    matrix.push(row);
    row = [];
  };

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      pushField();
    } else if (ch === "\n") {
      pushRow();
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    pushRow();
  }

  const header = (matrix.shift() ?? []).map((h) => h.trim());
  return matrix
    .filter((cells) => cells.some((cell) => cell.trim() !== ""))
    .map((cells) => {
      const record: PreviewRow = {};
      header.forEach((name, index) => {
        record[name] = cells[index] ?? "";
      });
      return record;
    });
}

function parseJsonlPreview(content: string): PreviewRow[] {
  const rows: PreviewRow[] = [];
  for (const line of content.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const value: unknown = JSON.parse(line);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("jsonl lines must be objects");
    }
    const record: PreviewRow = {};
    for (const [key, cell] of Object.entries(value as Record<string, unknown>)) {
      record[key] = cell == null ? "" : String(cell);
    }
    rows.push(record);
  }
  return rows;
}

/** Parses uploaded/pasted result-file content into raw rows. Throws on
 * malformed input (same contract as the backend parser). */
export function parsePreviewRows(content: string, format: PreviewFormat): PreviewRow[] {
  const clean = content.startsWith("﻿") ? content.slice(1) : content;
  return format === "jsonl" ? parseJsonlPreview(clean) : parseCsvPreview(clean);
}

function firstNonEmpty(raw: PreviewRow, keys: string[]): string {
  for (const key of keys) {
    const value = raw[key];
    if (value !== undefined && value.trim() !== "") {
      return value;
    }
  }
  return "";
}

/**
 * Computes preview counts for the wizard's confirmation step. A row is
 * "invalid" under the same loose rules the backend uses (needs a query
 * text, a product id, a title and an integer rank); a valid row "matches"
 * when its normalized query text exists in the project query library.
 */
export function computePreviewStats(
  rows: PreviewRow[],
  libraryTexts: Set<string>,
): PreviewStats {
  const matched = new Set<string>();
  const unmatched = new Set<string>();
  const unmatchedSamples: string[] = [];
  let invalidRows = 0;

  for (const raw of rows) {
    const queryText = firstNonEmpty(raw, ["query", "text", "query_text"]).trim();
    const productId = firstNonEmpty(raw, ["product_id", "productId"]).trim();
    const title = firstNonEmpty(raw, ["title"]).trim();
    const rankRaw = firstNonEmpty(raw, ["rank", "position"]).trim();
    const rank = Number(rankRaw);
    const rankOk = rankRaw !== "" && Number.isInteger(rank);

    if (productId === "" || title === "" || queryText === "" || !rankOk) {
      invalidRows++;
      continue;
    }

    const normalized = normalizeQueryText(queryText);
    if (libraryTexts.has(normalized)) {
      matched.add(normalized);
    } else if (!unmatched.has(normalized)) {
      unmatched.add(normalized);
      if (unmatchedSamples.length < MAX_SAMPLES) {
        unmatchedSamples.push(queryText);
      }
    }
  }

  return {
    parsedRows: rows.length,
    matchedQueries: matched.size,
    unmatchedQueries: unmatched.size,
    invalidRows,
    unmatchedSamples,
  };
}
