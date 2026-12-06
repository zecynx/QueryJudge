import {
  createAuditResource,
  createJudgmentsResource,
  createQcResource,
} from "./resources/analysis.js";
import { createExportsResource } from "./resources/exports.js";
import { createGoldenTasksResource } from "./resources/golden-tasks.js";
import { createLlmConfigsResource } from "./resources/llm-configs.js";
import {
  createArbitrationResource,
  createExamResource,
  createTasksResource,
} from "./resources/participation.js";
import { createPerformanceResource } from "./resources/performance.js";
import { createProjectsResource } from "./resources/projects.js";
import { createQueriesResource } from "./resources/queries.js";
import { createQuerySetsResource } from "./resources/query-sets.js";
import { createLlmCalibrationsResource } from "./resources/round-ops.js";
import { createRoundsResource } from "./resources/rounds.js";
import { createSearchSourcesResource } from "./resources/search-sources.js";
import type {
  ClientOptions,
  QueryJudgeClient,
  QueryValue,
  RequestOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_API_PREFIX = "/v1";
const UNEXPECTED_HTML_MESSAGE =
  "服务端可能早于 2.5.0，升级或设置 QUERYJUDGE_API_PREFIX=/api。";

/** An error returned by the QueryJudge REST API or its transport. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string = code,
    public readonly issues?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Removes trailing slashes from the deployment origin. */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

/** Normalizes a prefix to have exactly one leading slash and no trailing slash. */
function normalizeApiPrefix(apiPrefix: string): string {
  const trimmed = apiPrefix.replace(/^\/+|\/+$/g, "");
  return trimmed === "" ? "" : `/${trimmed}`;
}

function encodeQuery(query?: Record<string, QueryValue>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  return params.toString();
}

/** Joins the base URL, API prefix, path, and query string into a request URL. */
export function buildUrl(
  baseUrl: string,
  apiPrefix: string,
  path: string,
  query?: Record<string, QueryValue>,
): string {
  if (!path.startsWith("/")) {
    throw new Error(`Request path must start with "/": ${path}`);
  }
  const search = encodeQuery(query);
  return `${normalizeBaseUrl(baseUrl)}${normalizeApiPrefix(apiPrefix)}${path}${
    search === "" ? "" : `?${search}`
  }`;
}

/** Creates a QueryJudge client bound to one deployment and token. */
export function createClient(options: ClientOptions): QueryJudgeClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const apiPrefix = options.apiPrefix ?? DEFAULT_API_PREFIX;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  function doFetch(input: string, init: RequestInit): Promise<Response> {
    return (options.fetch ?? globalThis.fetch)(input, init);
  }

  async function send(
    method: string,
    path: string,
    opts?: RequestOptions,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${options.token}`,
    };
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(opts?.timeoutMs ?? timeoutMs),
    };

    if (opts?.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    let response: Response;
    try {
      response = await doFetch(buildUrl(baseUrl, apiPrefix, path, opts?.query), init);
    } catch (error) {
      // A fetch validation error may include the authorization header; never
      // let the token reach a caller or an agent transcript.
      throw redactToken(error, options.token);
    }

    if (!response.ok) {
      throw await toApiError(response);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("text/html")) {
      // A pre-2.5.0 Node server serves index.html for authenticated unknown
      // /v1 paths, so a 2xx HTML body means the request never reached the API.
      throw new ApiError(response.status, "unexpected_html", UNEXPECTED_HTML_MESSAGE);
    }

    return response;
  }

  async function request<T = unknown>(
    method: string,
    path: string,
    opts?: RequestOptions,
  ): Promise<T> {
    const response = await send(method, path, opts);
    const text = await response.text();
    if (text === "") {
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }

  async function requestText(
    method: string,
    path: string,
    opts?: RequestOptions,
  ): Promise<string> {
    const response = await send(method, path, opts);
    return response.text();
  }

  async function requestBytes(
    method: string,
    path: string,
    opts?: RequestOptions,
  ): Promise<Uint8Array> {
    const response = await send(method, path, opts);
    return new Uint8Array(await response.arrayBuffer());
  }

  return {
    request,
    requestText,
    requestBytes,
    rounds: createRoundsResource(request),
    llmCalibrations: createLlmCalibrationsResource(request),
    judgments: createJudgmentsResource(request),
    qc: createQcResource(request),
    audit: createAuditResource(request),
    exam: createExamResource(request),
    tasks: createTasksResource(request),
    arbitration: createArbitrationResource(request),
    performance: createPerformanceResource(request),
    exports: createExportsResource(requestBytes),
    projects: createProjectsResource(request),
    queries: createQueriesResource(request),
    querySets: createQuerySetsResource(request),
    goldenTasks: createGoldenTasksResource(request),
    searchSources: createSearchSourcesResource(request),
    llmConfigs: createLlmConfigsResource(request),
  };
}

/** Removes the configured token from a transport error before it is rethrown. */
function redactToken(error: unknown, token: string): unknown {
  if (token === "") {
    return error;
  }
  if (error instanceof Error) {
    if (error.message.includes(token)) {
      const message = error.message.split(token).join("<redacted>");
      try {
        error.message = message;
        return error;
      } catch {
        // Platform errors such as DOMException may expose a read-only message.
        // Preserve their observable name and stack on a plain Error.
        const redacted = new Error(message);
        redacted.name = error.name;
        redacted.stack = error.stack?.split(token).join("<redacted>");
        return redacted;
      }
    }
    return error;
  }
  if (typeof error === "string") {
    return error.split(token).join("<redacted>");
  }
  return error;
}

/** Maps a failed response to the worker error envelope or an HTTP fallback. */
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
      return new ApiError(response.status, error, error, issues);
    }
  } catch {
    // Non-JSON error bodies fall back to the HTTP status code below.
  }
  return new ApiError(response.status, `http_${response.status}`);
}
