/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, vi } from "vitest";
import {
  annotateWithOpenAI,
  annotateWithWorkersAI,
  LlmError,
  parseAnnotateResponse,
} from "@queryjudge/core/llm/provider";
import {
  buildAnnotateVars,
  DEFAULT_PROMPT_TEMPLATE,
  gradingDescription,
  renderPrompt,
  type AnnotateContext,
} from "@queryjudge/core/llm/prompt";
import type { WorkersAiRunner } from "@queryjudge/core/runtime/services";

async function llmErrorFrom(promise: Promise<unknown>): Promise<LlmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LlmError) return error;
    throw error;
  }
  throw new Error("expected LlmError");
}

function parseError(content: string, maxGrade = 3): LlmError {
  try {
    parseAnnotateResponse(content, maxGrade);
  } catch (error) {
    if (error instanceof LlmError) return error;
    throw error;
  }
  throw new Error("expected LlmError");
}

describe("renderPrompt", () => {
  it("replaces every known variable, including repeated occurrences", () => {
    const out = renderPrompt("{{query}} / {{title}} / {{query}}", {
      query: "蓝牙耳机",
      title: "索尼耳机",
    });
    expect(out).toBe("蓝牙耳机 / 索尼耳机 / 蓝牙耳机");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(renderPrompt("{{query}} {{unknown}}", { query: "q" })).toBe(
      "q {{unknown}}",
    );
  });

  it("matches placeholder names exactly (no trimming)", () => {
    expect(renderPrompt("{{ q }}", { q: "x" })).toBe("{{ q }}");
  });
});

describe("gradingDescription", () => {
  it("describes the 4-level scale exactly", () => {
    expect(gradingDescription(4)).toBe("0=无关, 1=边缘相关, 2=相关, 3=完全相关");
  });

  it("describes the 2-level scale", () => {
    expect(gradingDescription(2)).toBe("0=无关, 1=相关");
  });

  it("describes the 3-level scale", () => {
    expect(gradingDescription(3)).toBe("0=无关, 1=部分相关, 2=完全相关");
  });

  it("describes the 5-level scale", () => {
    expect(gradingDescription(5)).toBe(
      "0=无关, 1=边缘相关, 2=部分相关, 3=相关, 4=完全相关",
    );
  });

  it("rejects unsupported level counts", () => {
    expect(() => gradingDescription(1)).toThrow();
    expect(() => gradingDescription(6)).toThrow();
  });
});

describe("DEFAULT_PROMPT_TEMPLATE + buildAnnotateVars", () => {
  it("renders the default template with no placeholders left", () => {
    const ctx: AnnotateContext = {
      query: "蓝牙耳机",
      product: {
        title: "索尼 WH-1000XM5",
        category: "数码",
        price: "1999",
        attrs: { color: "黑" },
      },
      levels: 4,
    };
    const vars = buildAnnotateVars(ctx);
    expect(vars).toEqual({
      query: "蓝牙耳机",
      title: "索尼 WH-1000XM5",
      category: "数码",
      price: "1999",
      attrs: '{"color":"黑"}',
      grading: "0=无关, 1=边缘相关, 2=相关, 3=完全相关",
      max_grade: "3",
    });
    const rendered = renderPrompt(DEFAULT_PROMPT_TEMPLATE, vars);
    expect(rendered).not.toMatch(/\{\{[^{}]+\}\}/);
    expect(rendered).toContain("蓝牙耳机");
    expect(rendered).toContain('{"grade"');
  });

  it("maps null category/price to empty strings and missing attrs to null", () => {
    const vars = buildAnnotateVars({
      query: "q",
      product: { title: "t", category: null, price: null, attrs: undefined },
      levels: 2,
    });
    expect(vars.category).toBe("");
    expect(vars.price).toBe("");
    expect(vars.attrs).toBe("null");
    expect(vars.max_grade).toBe("1");
    expect(vars.grading).toBe("0=无关, 1=相关");
  });

  it("renders the default template with the confidence output contract", () => {
    const ctx: AnnotateContext = {
      query: "蓝牙耳机",
      product: {
        title: "索尼 WH-1000XM5",
        category: "数码",
        price: "1999",
        attrs: { color: "黑" },
      },
      levels: 4,
    };
    const rendered = renderPrompt(DEFAULT_PROMPT_TEMPLATE, buildAnnotateVars(ctx));
    expect(rendered).toContain('"confidence"');
    expect(rendered).toContain("0 到 1 之间的小数");
  });
});

describe("parseAnnotateResponse", () => {
  it("parses a plain JSON object", () => {
    expect(parseAnnotateResponse('{"grade": 2, "reason": "相关"}', 3)).toEqual({
      grade: 2,
      reason: "相关",
      confidence: null,
    });
  });

  it("parses JSON inside a markdown fence", () => {
    const content = '```json\n{"grade": 1, "reason": "边缘"}\n```';
    expect(parseAnnotateResponse(content, 3)).toEqual({
      grade: 1,
      reason: "边缘",
      confidence: null,
    });
  });

  it("parses JSON surrounded by prose", () => {
    const content = '分析如下：\n{"grade": 3, "reason": "完全匹配"}\n以上。';
    expect(parseAnnotateResponse(content, 3)).toEqual({
      grade: 3,
      reason: "完全匹配",
      confidence: null,
    });
  });

  it("defaults reason to an empty string when missing", () => {
    expect(parseAnnotateResponse('{"grade": 0}', 3)).toEqual({
      grade: 0,
      reason: "",
      confidence: null,
    });
  });

  it("rejects out-of-range or non-integer grades", () => {
    for (const grade of [-1, 99, 3.5, "2"]) {
      const error = parseError(JSON.stringify({ grade, reason: "x" }), 3);
      expect(error.code).toBe("invalid_response");
    }
  });

  it("rejects a missing grade", () => {
    expect(parseError('{"reason": "x"}', 3).code).toBe("invalid_response");
  });

  it("rejects a non-string reason", () => {
    expect(parseError('{"grade": 1, "reason": 42}', 3).code).toBe(
      "invalid_response",
    );
  });

  it("rejects content with no parseable JSON object", () => {
    expect(parseError("我完全无法判断", 3).code).toBe("invalid_response");
    expect(parseError("{not valid json}", 3).code).toBe("invalid_response");
  });

  it("parses confidence when present", () => {
    expect(
      parseAnnotateResponse(
        '{"grade": 2, "reason": "相关", "confidence": 0.85}',
        3,
      ),
    ).toEqual({
      grade: 2,
      reason: "相关",
      confidence: 0.85,
    });
  });

  it("defaults confidence to null when missing", () => {
    expect(parseAnnotateResponse('{"grade": 2, "reason": "相关"}', 3)).toEqual({
      grade: 2,
      reason: "相关",
      confidence: null,
    });
  });

  it("accepts confidence boundary values 0 and 1", () => {
    expect(
      parseAnnotateResponse('{"grade": 1, "confidence": 0}', 3),
    ).toMatchObject({ confidence: 0 });
    expect(
      parseAnnotateResponse('{"grade": 1, "confidence": 1}', 3),
    ).toMatchObject({ confidence: 1 });
  });

  it("rejects confidence outside [0, 1]", () => {
    for (const confidence of [-0.1, 1.1]) {
      const error = parseError(
        JSON.stringify({ grade: 1, confidence }),
        3,
      );
      expect(error.code).toBe("invalid_response");
    }
  });

  it("rejects a non-number confidence", () => {
    const error = parseError(
      '{"grade": 1, "confidence": "high"}',
      3,
    );
    expect(error.code).toBe("invalid_response");
  });
});

const OPENAI_CFG = {
  endpoint: "https://llm.example.com/v1",
  model: "gpt-4o-mini",
  apiKey: "sk-test-key",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chatPayload(content: unknown): unknown {
  return { choices: [{ message: { content } }] };
}

describe("annotateWithOpenAI", () => {
  it("posts to {endpoint}/chat/completions with a Bearer header and parses the reply", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(chatPayload('{"grade": 2, "reason": "相关"}')),
    );
    const result = await annotateWithOpenAI(OPENAI_CFG, "PROMPT", 3, fetchImpl);
    expect(result).toEqual({ grade: 2, reason: "相关", confidence: null });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = fetchImpl.mock.calls[0];
    expect(call[0]).toBe("https://llm.example.com/v1/chat/completions");
    const init = call[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer sk-test-key",
    );
    expect(JSON.parse(init.body as string)).toEqual({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "PROMPT" }],
      temperature: 0,
    });
  });

  it("strips trailing slashes from the endpoint before joining the path", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(chatPayload('{"grade": 1}')),
    );
    await annotateWithOpenAI(
      { ...OPENAI_CFG, endpoint: "https://llm.example.com/v1/" },
      "P",
      3,
      fetchImpl,
    );
    expect(fetchImpl.mock.calls[0][0]).toBe(
      "https://llm.example.com/v1/chat/completions",
    );
  });

  it("omits the Authorization header when no api key is configured", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(chatPayload('{"grade": 1}')),
    );
    await annotateWithOpenAI({ ...OPENAI_CFG, apiKey: null }, "P", 3, fetchImpl);
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.headers as Record<string, string>).not.toHaveProperty(
      "Authorization",
    );
  });

  it("maps a non-2xx response to http_error without leaking the api key", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      new Response("bad gateway", { status: 502 }),
    );
    const error = await llmErrorFrom(
      annotateWithOpenAI(OPENAI_CFG, "P", 3, fetchImpl),
    );
    expect(error.code).toBe("http_error");
    expect(error.httpStatus).toBe(502);
    expect(error.message).not.toContain("sk-test-key");
  });

  it("maps an abort while reading the body to timeout", async () => {
    const abortError = new Error("The operation was aborted");
    abortError.name = "AbortError";
    const stalledBody = {
      ok: true,
      status: 200,
      json: () => Promise.reject(abortError),
    } as unknown as Response;
    const fetchImpl = vi.fn<typeof fetch>(async () => stalledBody);
    const error = await llmErrorFrom(
      annotateWithOpenAI(OPENAI_CFG, "P", 3, fetchImpl),
    );
    expect(error.code).toBe("timeout");
  });

  it("maps a fetch-level abort to timeout", async () => {
    const abortError = new Error("The operation was aborted");
    abortError.name = "AbortError";
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw abortError;
    });
    const error = await llmErrorFrom(
      annotateWithOpenAI(OPENAI_CFG, "P", 3, fetchImpl),
    );
    expect(error.code).toBe("timeout");
  });

  it("scrubs the api key from network-error messages", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new Error("connect failed for key sk-test-key");
    });
    const error = await llmErrorFrom(
      annotateWithOpenAI(OPENAI_CFG, "P", 3, fetchImpl),
    );
    expect(error.message).not.toContain("sk-test-key");
    expect(error.message).toContain("[redacted]");
  });

  it("maps malformed chat-completions payloads to invalid_response", async () => {
    for (const payload of [
      {},
      { choices: [] },
      { choices: [{ message: {} }] },
      chatPayload(42),
    ]) {
      const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(payload));
      const error = await llmErrorFrom(
        annotateWithOpenAI(OPENAI_CFG, "P", 3, fetchImpl),
      );
      expect(error.code).toBe("invalid_response");
    }
  });

  it("propagates invalid_response for unparseable LLM content", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(chatPayload("没有 JSON")),
    );
    const error = await llmErrorFrom(
      annotateWithOpenAI(OPENAI_CFG, "P", 3, fetchImpl),
    );
    expect(error.code).toBe("invalid_response");
  });
});

describe("annotateWithWorkersAI", () => {
  it("throws not_configured when the AI binding is missing", async () => {
    const error = await llmErrorFrom(
      annotateWithWorkersAI(undefined, "@cf/meta/llama-3.1-8b-instruct", "P", 3),
    );
    expect(error.code).toBe("not_configured");
  });

  it("runs the model and parses the response field", async () => {
    const run = vi.fn(async () => ({
      response: '{"grade": 3, "reason": "完全相关"}',
    }));
    const ai = { run } as unknown as WorkersAiRunner;
    const result = await annotateWithWorkersAI(
      ai,
      "@cf/meta/llama-3.1-8b-instruct",
      "PROMPT",
      3,
    );
    expect(result).toEqual({
      grade: 3,
      reason: "完全相关",
      confidence: null,
    });
    expect(run).toHaveBeenCalledWith("@cf/meta/llama-3.1-8b-instruct", {
      messages: [{ role: "user", content: "PROMPT" }],
    });
  });

  it("maps a missing response field to invalid_response", async () => {
    const ai = {
      run: async () => ({ unexpected: true }),
    } as unknown as WorkersAiRunner;
    const error = await llmErrorFrom(annotateWithWorkersAI(ai, "m", "P", 3));
    expect(error.code).toBe("invalid_response");
  });

  it("maps binding failures to http_error", async () => {
    const ai = {
      run: async () => {
        throw new Error("model unavailable");
      },
    } as unknown as WorkersAiRunner;
    const error = await llmErrorFrom(annotateWithWorkersAI(ai, "m", "P", 3));
    expect(error.code).toBe("http_error");
    expect(error.message).toContain("model unavailable");
  });
});
