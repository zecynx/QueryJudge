import type { McpConfig } from "./config.js";

type QueryValue = string | number | boolean | undefined;

interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
}

interface TextRequestOptions {
  query?: Record<string, QueryValue>;
}

/** An error returned by the QueryJudge worker REST API. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly issues?: unknown,
  ) {
    super(code);
    this.name = "ApiError";
  }
}

/**
 * Minimal HTTP client for the QueryJudge worker API.
 *
 * It only serializes requests and maps the worker error envelope
 * ({ error: string, issues?: unknown }) into ApiError. Transport failures
 * (network errors, timeouts) are rethrown for result mapping with the
 * configured token redacted from their message.
 */
export class ApiClient {
  private readonly cfg: McpConfig;

  constructor(cfg: McpConfig) {
    this.cfg = { ...cfg, baseUrl: cfg.baseUrl.replace(/\/+$/, "") };
  }

  async request<T = unknown>(
    method: string,
    path: string,
    opts?: RequestOptions,
  ): Promise<T> {
    const response = await this.send(method, path, opts);
    const text = await response.text();
    if (text === "") {
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }

  async requestText(
    method: string,
    path: string,
    opts?: TextRequestOptions,
  ): Promise<string> {
    const response = await this.send(method, path, opts);
    return response.text();
  }

  private buildUrl(path: string, query?: Record<string, QueryValue>): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) {
        params.set(key, String(value));
      }
    }
    const search = params.toString();
    return `${this.cfg.baseUrl}${path}${search ? `?${search}` : ""}`;
  }

  private async send(
    method: string,
    path: string,
    opts?: RequestOptions,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.cfg.token}`,
    };
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    };

    if (opts?.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    let response: Response;
    try {
      response = await fetch(this.buildUrl(path, opts?.query), init);
    } catch (error) {
      // Native fetch may include header values in validation errors; the
      // token must never reach a tool result or agent transcript.
      throw redactToken(error, this.cfg.token);
    }
    if (!response.ok) {
      throw await toApiError(response);
    }
    return response;
  }
}

/** Removes the configured token from a transport error before it is mapped. */
function redactToken(error: unknown, token: string): unknown {
  if (!token) {
    return error;
  }
  if (error instanceof Error) {
    if (error.message.includes(token)) {
      error.message = error.message.split(token).join("<redacted>");
    }
    return error;
  }
  if (typeof error === "string") {
    return error.split(token).join("<redacted>");
  }
  return error;
}

async function toApiError(response: Response): Promise<ApiError> {
  const text = await response.text();
  try {
    const body: unknown = JSON.parse(text);
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof (body as { error: unknown }).error === "string"
    ) {
      const { error, issues } = body as { error: string; issues?: unknown };
      return new ApiError(response.status, error, issues);
    }
  } catch {
    // Non-JSON error bodies fall back to the HTTP status code below.
  }
  return new ApiError(response.status, `http_${response.status}`);
}
