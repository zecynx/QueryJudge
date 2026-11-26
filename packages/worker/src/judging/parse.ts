/**
 * Generic delimiter-based row parsing for query/product import files.
 *
 * Shared by the query import API (Task 2) and reused by later import
 * endpoints. Hand-rolled on purpose (no deps): the Workers runtime only
 * needs a small, well-tested subset of CSV — quoted fields, escaped quotes
 * (`""`), and embedded commas/newlines — plus one-object-per-line JSONL.
 */

export type DelimitedFormat = "csv" | "jsonl";

export type RawRow = Record<string, string>;

export interface NormalizedQueryRow {
  text: string;
  category?: string;
  queryType?: string;
  frequency?: number;
}

/**
 * Parses `content` into rows of string cells. CSV uses the first line as
 * the header row; JSONL parses one JSON object per non-blank line and
 * stringifies non-string values so downstream code sees uniform strings.
 * Throws on malformed input (bad quotes are tolerated, invalid JSONL is
 * not).
 */
export function parseDelimited(content: string, format: DelimitedFormat): RawRow[] {
  const clean = content.startsWith("\uFEFF") ? content.slice(1) : content;
  if (format === "jsonl") {
    return parseJsonl(clean);
  }
  return parseCsv(clean);
}

function parseJsonl(content: string): RawRow[] {
  const rows: RawRow[] = [];
  for (const line of content.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const value: unknown = JSON.parse(line);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("jsonl lines must be objects");
    }
    const row: RawRow = {};
    for (const [key, cell] of Object.entries(value as Record<string, unknown>)) {
      // Object cells (e.g. a JSONL `attrs` object) must round-trip as JSON
      // text — a bare String() would corrupt them into "[object Object]".
      row[key] =
        cell == null
          ? ""
          : typeof cell === "object"
            ? JSON.stringify(cell)
            : String(cell);
    }
    rows.push(row);
  }
  return rows;
}

function parseCsv(content: string): RawRow[] {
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
      const record: RawRow = {};
      header.forEach((name, index) => {
        record[name] = cells[index] ?? "";
      });
      return record;
    });
}

function firstNonEmpty(raw: RawRow, keys: string[]): string {
  for (const key of keys) {
    const value = raw[key];
    if (value !== undefined && value.trim() !== "") {
      return value;
    }
  }
  return "";
}

/**
 * Normalizes a raw import row into a query row. Returns null when no usable
 * text is present (the row is then counted as skipped). Accepts common
 * header aliases (`text`/`query`/`query_text`, `queryType`/`query_type`);
 * invalid frequency values are dropped rather than failing the import.
 */
export function normalizeQueryRow(raw: RawRow): NormalizedQueryRow | null {
  const text = firstNonEmpty(raw, ["text", "query", "query_text"]).trim();
  if (text === "") {
    return null;
  }

  const row: NormalizedQueryRow = { text };

  const category = firstNonEmpty(raw, ["category"]).trim();
  if (category !== "") {
    row.category = category;
  }

  const queryType = firstNonEmpty(raw, ["queryType", "query_type"]).trim();
  if (queryType !== "") {
    row.queryType = queryType;
  }

  const frequencyRaw = firstNonEmpty(raw, ["frequency"]).trim();
  if (frequencyRaw !== "") {
    const frequency = Number(frequencyRaw);
    if (Number.isInteger(frequency) && frequency >= 0) {
      row.frequency = frequency;
    }
  }

  return row;
}
