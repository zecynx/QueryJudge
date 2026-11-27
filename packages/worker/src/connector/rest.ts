// Generic REST search connector (M6 Task 3).
//
// Turns any search HTTP endpoint that follows the template conventions into
// FetchedProduct[]. Three layers:
//   1. renderTemplate / renderPathTemplate — `{{var}}` substitution for
//      request templates (raw values / URL-path-encoded values).
//   2. resolvePath    — minimal JSONPath subset for response mapping.
//   3. fetchProducts  — URL/header/body assembly, 10s-timeout fetch, and
//      response mapping (dedupe by product_id, rank = deduped index + 1).
//
// Workers-only: uses fetch, AbortController, URLSearchParams — no Node APIs.

import { z } from "zod";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ConnectorErrorCode =
  | "invalid_config" // requestTpl/responseMap fail zod validation
  | "fetch_failed" // network error or 10s timeout
  | "http_error" // non-2xx response (carries `status`)
  | "invalid_json" // response body is not JSON
  | "mapping_error"; // items path missing / not an array / malformed path

export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode;
  readonly status?: number;

  constructor(code: ConnectorErrorCode, message: string, status?: number) {
    super(message);
    this.name = "ConnectorError";
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Zod schemas — exported for reuse by the Task 4 CRUD routes.
// ---------------------------------------------------------------------------

// Mapping paths must use the JSONPath subset below and therefore start with
// `$`. Enforcing it here catches config mistakes at CRUD time instead of at
// fetch time. The refine reuses parsePath (function declaration, hoisted) so
// syntactically malformed paths are rejected at validation time too.
const jsonPathSchema = z
  .string()
  .min(1)
  .regex(/^\$/, "path must start with '$'")
  .refine(
    (path) => {
      try {
        parsePath(path);
        return true;
      } catch {
        return false;
      }
    },
    { message: "malformed mapping path" },
  );

export const requestTplSchema = z.object({
  method: z.enum(["GET", "POST"]),
  // URL path appended to the endpoint; may contain {{query}} — variable
  // values are encodeURIComponent'd at render time (renderPathTemplate), so a
  // `?`/`#`/` ` in the query cannot break out of the path segment.
  path: z.string().default(""),
  // Header values may contain {{query}}.
  headers: z.record(z.string(), z.string()).default({}),
  // Values may contain {{query}} / {{size}} / {{offset}}; URL-encoded at
  // assembly time via URLSearchParams.
  query_params: z.record(z.string(), z.string()).default({}),
  // Body template (POST only; ignored for GET). May contain the same vars.
  // For JSON bodies use {{query_json}} — raw {{query}} containing `"` or `\`
  // produces invalid JSON.
  body: z.string().nullable().default(null),
});

export const responseMapSchema = z.object({
  // Path resolving to the result array.
  items: jsonPathSchema,
  fields: z.object({
    product_id: jsonPathSchema,
    title: jsonPathSchema.optional(),
    category: jsonPathSchema.optional(),
    image_url: jsonPathSchema.optional(),
    price: jsonPathSchema.optional(),
    // attr name → path; values are carried through untyped (unknown).
    attrs: z.record(z.string(), jsonPathSchema).optional(),
  }),
});

export type RequestTpl = z.infer<typeof requestTplSchema>;
export type ResponseMap = z.infer<typeof responseMapSchema>;

// ---------------------------------------------------------------------------
// renderTemplate
// ---------------------------------------------------------------------------

const PLACEHOLDER_RE = /\{\{([^{}]+)\}\}/g;

function render(
  tpl: string,
  vars: Record<string, string>,
  encode: (value: string) => string,
): string {
  return tpl.replace(PLACEHOLDER_RE, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name)
      ? encode(vars[name])
      : match,
  );
}

/**
 * Replaces `{{name}}` placeholders with vars[name]. Exact match — the name is
 * NOT trimmed (`{{ q }}` looks up a variable literally named " q "), and
 * values are substituted raw (no encoding). Unknown placeholders are left
 * untouched so templates may contain other literal `{{...}}` text.
 */
export function renderTemplate(
  tpl: string,
  vars: Record<string, string>,
): string {
  return render(tpl, vars, (value) => value);
}

/**
 * renderTemplate for URL paths: variable values are encodeURIComponent'd so
 * reserved characters (`?`, `#`, `&`, space, ...) in the query text stay
 * inside the path segment and cannot open a fake query string or fragment.
 * Literal template text is left as-is (template authors keep full control of
 * the static path shape).
 */
export function renderPathTemplate(
  tpl: string,
  vars: Record<string, string>,
): string {
  return render(tpl, vars, encodeURIComponent);
}

// ---------------------------------------------------------------------------
// resolvePath — minimal JSONPath subset
// ---------------------------------------------------------------------------

type Segment =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "wildcard" };

function parsePath(path: string): Segment[] {
  if (!path.startsWith("$")) {
    throw new Error(`Invalid path "${path}": must start with '$'`);
  }
  const segments: Segment[] = [];
  let i = 1;
  while (i < path.length) {
    if (path[i] === ".") {
      i++;
      const start = i;
      while (i < path.length && path[i] !== "." && path[i] !== "[") i++;
      if (i === start) {
        throw new Error(`Invalid path "${path}": empty key at offset ${start}`);
      }
      segments.push({ kind: "key", key: path.slice(start, i) });
    } else if (path.startsWith("[*]", i)) {
      segments.push({ kind: "wildcard" });
      i += 3;
    } else if (path[i] === "[" && (path[i + 1] === "'" || path[i + 1] === '"')) {
      const quote = path[i + 1];
      const end = path.indexOf(`${quote}]`, i + 2);
      if (end === -1) {
        throw new Error(`Invalid path "${path}": unterminated quoted key`);
      }
      segments.push({ kind: "key", key: path.slice(i + 2, end) });
      i = end + 2;
    } else if (path[i] === "[") {
      const end = path.indexOf("]", i);
      const raw = end === -1 ? "" : path.slice(i + 1, end);
      if (end === -1 || !/^\d+$/.test(raw)) {
        throw new Error(
          `Invalid path "${path}": expected [number], [*] or ['key'] at offset ${i}`,
        );
      }
      segments.push({ kind: "index", index: Number(raw) });
      i = end + 1;
    } else {
      throw new Error(
        `Invalid path "${path}": unexpected '${path[i]}' at offset ${i}`,
      );
    }
  }
  return segments;
}

function resolveSegments(value: unknown, segments: Segment[]): unknown {
  if (segments.length === 0) return value;
  const [head, ...rest] = segments;
  if (head.kind === "wildcard") {
    if (!Array.isArray(value)) return undefined;
    return value.map((element) => resolveSegments(element, rest));
  }
  if (value === null || value === undefined || typeof value !== "object") {
    return undefined;
  }
  if (head.kind === "index") {
    if (!Array.isArray(value)) return undefined;
    return resolveSegments(value[head.index], rest);
  }
  // Key access on an array is not part of the subset (use [n] or [*]).
  if (Array.isArray(value)) return undefined;
  return resolveSegments((value as Record<string, unknown>)[head.key], rest);
}

/**
 * Minimal JSONPath subset resolver. Supported syntax:
 *   $            document root (required prefix)
 *   .key         object key               — $.a.b.c
 *   [n]          array index              — $.a[0].b
 *   [*]          array expansion: maps the remaining path over each element
 *                and returns the array of results — $.a[*].b; a trailing [*]
 *                returns the array itself
 *   ['key']      quoted key (single or double quotes; no escapes) — $['key']
 * Anything else throws (malformed path). A path that is syntactically valid
 * but does not exist in the data resolves to undefined — never throws.
 */
export function resolvePath(data: unknown, path: string): unknown {
  return resolveSegments(data, parsePath(path));
}

// ---------------------------------------------------------------------------
// fetchProducts
// ---------------------------------------------------------------------------

export interface FetchProductsRequest {
  endpoint: string;
  auth: { type: "none" | "header" | "query"; name: string; value: string };
  requestTpl: unknown;
  responseMap: unknown;
  queryText: string;
  topN: number;
}

export interface FetchedProduct {
  product_id: string;
  title: string | null;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: Record<string, unknown> | null;
  rank: number;
}

const FETCH_TIMEOUT_MS = 10_000;

/** application/x-www-form-urlencoded encoding (what URLSearchParams emits):
 *  like encodeURIComponent except space → `+` and a different allowlist. */
function formEncode(value: string): string {
  return new URLSearchParams({ "": value }).toString().slice(1);
}

/** Scrubs the credential out of third-party error messages before they are
 *  surfaced (a failing fetch may echo the request URL, which for
 *  auth.type='query' contains the secret). Covers every form the secret can
 *  take inside a URL: the raw text, encodeURIComponent output (space → %20)
 *  and URLSearchParams/form output (space → +) — replacing only the raw form
 *  would leak reversibly-encoded credentials. */
function sanitize(message: string, secret: string): string {
  if (secret === "") return message;
  let out = message;
  for (const form of new Set([secret, encodeURIComponent(secret), formEncode(secret)])) {
    if (form !== "") out = out.split(form).join("[redacted]");
  }
  return out;
}

/**
 * Scalar coercion policy (documented choice): strings pass through; numbers
 * and booleans are coerced via String(); objects/arrays and null/undefined
 * map to null — String({}) would produce the useless "[object Object]".
 */
function toScalar(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

export async function fetchProducts(
  fetchFn: typeof fetch,
  req: FetchProductsRequest,
): Promise<FetchedProduct[]> {
  const tplResult = requestTplSchema.safeParse(req.requestTpl);
  if (!tplResult.success) {
    throw new ConnectorError(
      "invalid_config",
      `Invalid request template: ${formatZodIssues(tplResult.error)}`,
    );
  }
  const mapResult = responseMapSchema.safeParse(req.responseMap);
  if (!mapResult.success) {
    throw new ConnectorError(
      "invalid_config",
      `Invalid response mapping: ${formatZodIssues(mapResult.error)}`,
    );
  }
  const tpl = tplResult.data;
  const map = mapResult.data;

  // Template vars:
  //   {{query}}      raw query text. Safe in query_params (URLSearchParams
  //                  encodes once at assembly) and headers. In a JSON body it
  //                  can produce invalid JSON (`"`, `\`) — prefer
  //                  {{query_json}} there; raw form kept for back-compat.
  //   {{query_json}} JSON-string-escaped query text WITHOUT the surrounding
  //                  quotes (JSON.stringify minus the outer `"`), for JSON
  //                  body templates: {"q":"{{query_json}}"} is always valid.
  //   {{size}} / {{offset}} — numeric strings.
  // Path templates are rendered separately via renderPathTemplate, which
  // encodes values — pre-encoding here would double-encode query_params.
  const vars = {
    query: req.queryText,
    query_json: JSON.stringify(req.queryText).slice(1, -1),
    size: String(req.topN),
    offset: "0", // M6 does not paginate
  };

  // --- URL assembly ---
  // Encoded path values keep `?`/`#` out of the path, so the `?`-detection
  // below only sees a real query string (endpoint's own or none).
  const base = `${req.endpoint}${renderPathTemplate(tpl.path, vars)}`;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(tpl.query_params)) {
    params.append(key, renderTemplate(value, vars));
  }
  if (req.auth.type === "query") {
    params.append(req.auth.name, req.auth.value);
  }
  const queryString = params.toString();
  const url = queryString
    ? `${base}${base.includes("?") ? "&" : "?"}${queryString}`
    : base;

  // --- headers / body ---
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(tpl.headers)) {
    headers[key] = renderTemplate(value, vars);
  }
  if (req.auth.type === "header") {
    headers[req.auth.name] = req.auth.value;
  }
  let body: string | undefined;
  if (tpl.method === "POST" && tpl.body !== null) {
    body = renderTemplate(tpl.body, vars);
    const hasContentType = Object.keys(headers).some(
      (key) => key.toLowerCase() === "content-type",
    );
    if (!hasContentType) headers["Content-Type"] = "application/json";
  }

  // --- fetch with 10s timeout (AbortController works in Workers) ---
  // The timer stays armed until the response BODY has been read: clearing
  // it when fetch resolves would only bound time-to-headers and let a
  // stalled body stream hang the request forever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: tpl.method,
        headers,
        body,
        signal: controller.signal,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ConnectorError(
        "fetch_failed",
        sanitize(`Search request failed: ${reason}`, req.auth.value),
      );
    }

    if (!response.ok) {
      throw new ConnectorError(
        "http_error",
        `Search endpoint returned HTTP ${response.status}`,
        response.status,
      );
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      // A body-read timeout surfaces as an AbortError from the cancelled
      // stream — report it as a fetch failure, not a JSON problem.
      if (error instanceof Error && error.name === "AbortError") {
        throw new ConnectorError(
          "fetch_failed",
          "Search request failed: timed out reading the response body",
        );
      }
      throw new ConnectorError(
        "invalid_json",
        "Search endpoint returned a non-JSON response",
      );
    }

    // --- response mapping ---
    try {
      const items = resolvePath(data, map.items);
      if (!Array.isArray(items)) {
        throw new ConnectorError(
          "mapping_error",
          `Items path "${map.items}" did not resolve to an array`,
        );
      }

      const fields = map.fields;
      const products: FetchedProduct[] = [];
      const seen = new Set<string>();
      let skipped = 0;
      for (const item of items.slice(0, req.topN)) {
        const productId = toScalar(resolvePath(item, fields.product_id));
        if (productId === null || productId === "") {
          skipped++;
          continue;
        }
        if (seen.has(productId)) continue; // keep first occurrence
        seen.add(productId);

        let attrs: Record<string, unknown> | null = null;
        if (fields.attrs) {
          attrs = {};
          for (const [name, path] of Object.entries(fields.attrs)) {
            const value = resolvePath(item, path);
            attrs[name] = value === undefined ? null : value;
          }
        }

        products.push({
          product_id: productId,
          title: fields.title ? toScalar(resolvePath(item, fields.title)) : null,
          category: fields.category
            ? toScalar(resolvePath(item, fields.category))
            : null,
          image_url: fields.image_url
            ? toScalar(resolvePath(item, fields.image_url))
            : null,
          price: fields.price
            ? toScalar(resolvePath(item, fields.price))
            : null,
          attrs,
          rank: products.length + 1, // rank = deduped array index + 1
        });
      }
      if (skipped > 0) {
        console.warn(
          `connector: skipped ${skipped} item(s) with missing/empty product_id`,
        );
      }
      return products;
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      // Malformed mapping paths throw from resolvePath — report as mapping_error.
      const reason = error instanceof Error ? error.message : String(error);
      throw new ConnectorError("mapping_error", reason);
    }
  } finally {
    clearTimeout(timer);
  }
}
