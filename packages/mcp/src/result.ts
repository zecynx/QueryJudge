import { ApiError } from "./client.js";

export const MAX_RESULT_BYTES = 256 * 1024;

const TRUNCATION_MARKER = "\n…[truncated: true]";

interface TextContent {
  type: "text";
  text: string;
}

interface ToolResult {
  content: [TextContent];
}

interface ToolErrorResult {
  isError: true;
  content: [TextContent];
}

export function toToolResult(data: unknown): ToolResult {
  const serialized = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return {
    content: [{ type: "text", text: truncateUtf8(serialized ?? String(data)) }],
  };
}

export function toErrorResult(err: unknown): ToolErrorResult {
  if (err instanceof ApiError) {
    const issues =
      err.issues === undefined ? "" : `\nissues: ${JSON.stringify(err.issues, null, 2)}`;
    return errorResult(`error: ${err.code} (HTTP ${err.status})${issues}`);
  }

  if (isTimeoutError(err)) {
    return errorResult("error: timeout");
  }

  const message = err instanceof Error ? err.message : String(err);
  return errorResult(`error: network_error: ${message}`);
}

function errorResult(text: string): ToolErrorResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function isTimeoutError(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("name" in err)) {
    return false;
  }
  const name = (err as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

/**
 * Truncates by UTF-8 byte length without splitting a multi-byte character.
 * The marker is appended after the truncated payload.
 */
function truncateUtf8(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= MAX_RESULT_BYTES) {
    return text;
  }

  let end = MAX_RESULT_BYTES;
  while (end > 0 && (bytes[end - 1]! & 0xc0) === 0x80) {
    end -= 1;
  }
  if (end > 0 && (bytes[end - 1]! & 0xc0) === 0xc0) {
    end -= 1;
  }

  return bytes.subarray(0, end).toString("utf8") + TRUNCATION_MARKER;
}
