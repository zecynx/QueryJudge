import { describe, expect, it } from "vitest";
import { ApiError } from "../src/client.js";
import { MAX_RESULT_BYTES, toErrorResult, toToolResult } from "../src/result.js";

describe("toToolResult", () => {
  it("formats objects as indented JSON and passes strings through verbatim", () => {
    const data = { id: "exam_1", nested: { ok: true }, count: 2 };
    expect(toToolResult(data)).toEqual({
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    });

    const raw = 'already text\nwith "quotes" and 中文 😀';
    expect(toToolResult(raw)).toEqual({
      content: [{ type: "text", text: raw }],
    });
  });

  it("truncates text larger than MAX_RESULT_BYTES and appends the marker", () => {
    const big = "a".repeat(MAX_RESULT_BYTES + 10_000);
    const text = toToolResult(big).content[0].text;

    expect(text.length).toBeLessThan(big.length);
    expect(text.endsWith("\n…[truncated: true]")).toBe(true);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(
      MAX_RESULT_BYTES + Buffer.byteLength("\n…[truncated: true]", "utf8"),
    );
  });
});

describe("toErrorResult", () => {
  it("maps ApiError, timeout/abort, and generic network errors", () => {
    const api = toErrorResult(new ApiError(403, "forbidden"));
    expect(api.isError).toBe(true);
    expect(api.content[0].text).toContain("forbidden");
    expect(api.content[0].text).toContain("HTTP 403");

    const withIssues = toErrorResult(
      new ApiError(
        400,
        "validation_failed",
        "validation_failed",
        [{ path: ["name"], message: "Required" }],
      ),
    );
    expect(withIssues.content[0].text).toContain("validation_failed");
    expect(withIssues.content[0].text).toContain("Required");

    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    expect(toErrorResult(timeout).isError).toBe(true);
    expect(toErrorResult(timeout).content[0].text).toContain("timeout");

    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(toErrorResult(abort).content[0].text).toContain("timeout");

    const network = toErrorResult(new Error("connection refused"));
    expect(network.isError).toBe(true);
    expect(network.content[0].text).toContain("network_error");
    expect(network.content[0].text).toContain("connection refused");
  });
});
