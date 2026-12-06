/** Query-string value accepted by the low-level transport methods. */
export type QueryValue = string | number | boolean | undefined;

/** Configuration for {@link createClient}. */
export interface ClientOptions {
  /** Origin of the QueryJudge deployment, for example `https://queryjudge.example.com`. */
  baseUrl: string;
  /** Bearer token used for every request. */
  token: string;
  /** Request timeout in milliseconds. Defaults to 10_000. */
  timeoutMs?: number;
  /** Path prefix mounted by the server. Defaults to `/v1`. */
  apiPrefix?: string;
  /** Fetch implementation override, primarily for tests. */
  fetch?: typeof fetch;
}

/** Options shared by every low-level request method. */
export interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Overrides the client timeout for this call (ms). */
  timeoutMs?: number;
}

/** The typed HTTP client returned by {@link createClient}. */
export interface QueryJudgeClient {
  /**
   * Low-level escape hatch; not covered by the compatibility promise.
   * Application code should prefer the resource methods once available.
   */
  request<T = unknown>(method: string, path: string, opts?: RequestOptions): Promise<T>;
  /**
   * Low-level escape hatch; not covered by the compatibility promise.
   * Application code should prefer the resource methods once available.
   */
  requestText(method: string, path: string, opts?: RequestOptions): Promise<string>;
  /**
   * Low-level escape hatch; not covered by the compatibility promise.
   * Application code should prefer the resource methods once available.
   */
  requestBytes(method: string, path: string, opts?: RequestOptions): Promise<Uint8Array>;
}
