// LLM provider execution core (M7).
//
// One contract over two providers: given a rendered prompt and the max
// grade, return { grade, reason } or throw LlmError. Workers-only — fetch,
// AbortController, no Node APIs. The api key never appears in error
// messages (same scrubbing policy as the search connector).

import type { WorkersAiRunner } from "../runtime/services";

export type LlmErrorCode =
  // Non-2xx from an openai_compatible endpoint (carries httpStatus), or a
  // Workers AI binding call that itself failed.
  | "http_error"
  // 2xx but the payload / reply content violates the output contract.
  | "invalid_response"
  // The 30s timer fired (headers or body), or a network-level failure
  // produced no HTTP response at all.
  | "timeout"
  // Workers AI binding absent.
  | "not_configured";

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly httpStatus?: number;

  constructor(code: LlmErrorCode, message: string, httpStatus?: number) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const OPENAI_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

/** Strips a markdown fence when present, then takes the first {...} block. */
function extractJsonObject(content: string): string | null {
  const trimmed = content.trim();
  const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/.exec(trimmed);
  const body = (fence ? fence[1] : trimmed).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  return body.slice(start, end + 1);
}

/**
 * Parses an LLM annotation reply into { grade, reason, confidence }. Tolerates
 * markdown fences and surrounding prose (the first {...} block is used). The
 * grade must be a JSON number — an integer in [0, maxGrade]; a string like
 * "2" is rejected. A missing reason defaults to "". A missing confidence
 * defaults to null; a present confidence must be a JSON number in [0, 1].
 * Anything else throws LlmError('invalid_response') so no dirty vote is ever
 * written.
 */
export function parseAnnotateResponse(
  content: string,
  maxGrade: number,
): { grade: number; reason: string; confidence: number | null } {
  const candidate = extractJsonObject(content);
  if (candidate === null) {
    throw new LlmError(
      "invalid_response",
      "LLM reply contains no JSON object",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new LlmError("invalid_response", "LLM reply is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LlmError("invalid_response", "LLM reply JSON is not an object");
  }
  const record = parsed as Record<string, unknown>;
  const grade = record.grade;
  if (
    typeof grade !== "number" ||
    !Number.isInteger(grade) ||
    grade < 0 ||
    grade > maxGrade
  ) {
    throw new LlmError(
      "invalid_response",
      `LLM grade must be an integer between 0 and ${maxGrade}`,
    );
  }
  const reason = record.reason === undefined ? "" : record.reason;
  if (typeof reason !== "string") {
    throw new LlmError("invalid_response", "LLM reason must be a string");
  }
  let confidence: number | null = null;
  if (record.confidence !== undefined) {
    if (
      typeof record.confidence !== "number" ||
      record.confidence < 0 ||
      record.confidence > 1
    ) {
      throw new LlmError(
        "invalid_response",
        "LLM confidence must be a number between 0 and 1",
      );
    }
    confidence = record.confidence;
  }
  return { grade, reason, confidence };
}

// ---------------------------------------------------------------------------
// Credential scrubbing
// ---------------------------------------------------------------------------

/** application/x-www-form-urlencoded encoding (what URLSearchParams emits):
 *  like encodeURIComponent except space → `+` and a different allowlist. */
function formEncode(value: string): string {
  return new URLSearchParams({ "": value }).toString().slice(1);
}

/** Scrubs the api key out of third-party error messages before they are
 *  surfaced (a failing fetch may echo request details). Covers the raw key
 *  and every URL-encoded form it could take — same policy as the search
 *  connector (M6). */
function sanitize(message: string, secret: string | null): string {
  if (!secret) return message;
  let out = message;
  for (const form of new Set([
    secret,
    encodeURIComponent(secret),
    formEncode(secret),
  ])) {
    if (form !== "") out = out.split(form).join("[redacted]");
  }
  return out;
}

// ---------------------------------------------------------------------------
// OpenAI-compatible chat completions
// ---------------------------------------------------------------------------

export interface OpenAiCompatibleConfig {
  endpoint: string;
  model: string;
  apiKey: string | null;
}

/** fetch-level failures: an abort is our 30s timer; anything else means no
 *  HTTP response was produced at all (DNS, refused, reset) — bucketed as
 *  'timeout' since the provider never answered. */
function mapFetchFailure(error: unknown, apiKey: string | null): LlmError {
  if (error instanceof Error && error.name === "AbortError") {
    return new LlmError("timeout", "LLM request timed out");
  }
  const reason = error instanceof Error ? error.message : String(error);
  return new LlmError(
    "timeout",
    sanitize(`LLM request failed: ${reason}`, apiKey),
  );
}

function extractChatContent(data: unknown): string | null {
  if (data === null || typeof data !== "object") return null;
  const choices = (data as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first: unknown = choices[0];
  if (first === null || typeof first !== "object") return null;
  const message = (first as { message?: unknown }).message;
  if (message === null || typeof message !== "object") return null;
  const content = (message as { content?: unknown }).content;
  return typeof content === "string" ? content : null;
}

/**
 * Calls an OpenAI-compatible endpoint: POST {endpoint 去尾斜杠}/chat/completions
 * with { model, messages: [{role:'user',content:prompt}], temperature: 0 }
 * and a Bearer header when an api key is configured. The 30s timeout stays
 * armed until the response BODY has been read — clearing it at headers
 * would only bound time-to-headers and let a stalled stream hang forever
 * (M6 lesson).
 */
export async function annotateWithOpenAI(
  cfg: OpenAiCompatibleConfig,
  prompt: string,
  maxGrade: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ grade: number; reason: string; confidence: number | null }> {
  const url = `${cfg.endpoint.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey) headers["Authorization"] = `Bearer ${cfg.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OPENAI_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cfg.model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      throw mapFetchFailure(error, cfg.apiKey);
    }

    if (!response.ok) {
      throw new LlmError(
        "http_error",
        `LLM endpoint returned HTTP ${response.status}`,
        response.status,
      );
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      // A body-read timeout surfaces as an AbortError from the cancelled
      // stream — report it as a timeout, not a JSON problem.
      if (error instanceof Error && error.name === "AbortError") {
        throw new LlmError(
          "timeout",
          "LLM request timed out reading the response body",
        );
      }
      throw new LlmError(
        "invalid_response",
        "LLM endpoint returned a non-JSON response",
      );
    }

    const content = extractChatContent(data);
    if (content === null) {
      throw new LlmError(
        "invalid_response",
        "LLM endpoint response has no choices[0].message.content string",
      );
    }
    return parseAnnotateResponse(content, maxGrade);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Workers AI
// ---------------------------------------------------------------------------

function extractAiContent(result: unknown): string | null {
  if (result === null || typeof result !== "object") return null;
  const response = (result as { response?: unknown }).response;
  return typeof response === "string" ? response : null;
}

/**
 * Runs a text-generation model on the Workers AI binding and parses the
 * `response` field. The binding is optional (local dev may lack it) — a
 * missing binding is a business error (not_configured), never a crash.
 */
export async function annotateWithWorkersAI(
  ai: WorkersAiRunner | undefined,
  model: string,
  prompt: string,
  maxGrade: number,
): Promise<{ grade: number; reason: string; confidence: number | null }> {
  if (ai === undefined) {
    throw new LlmError(
      "not_configured",
      "Workers AI binding is not configured",
    );
  }
  let result: unknown;
  try {
    result = await ai.run(model, {
      messages: [{ role: "user", content: prompt }],
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new LlmError("http_error", `Workers AI run failed: ${reason}`);
  }
  const content = extractAiContent(result);
  if (content === null) {
    throw new LlmError(
      "invalid_response",
      "Workers AI response has no response string",
    );
  }
  return parseAnnotateResponse(content, maxGrade);
}
