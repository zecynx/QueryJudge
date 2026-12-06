import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@queryjudge/api-client";
import { ApiError } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import { toErrorResult } from "../src/result.js";

const validToken = `qj_${"a".repeat(64)}`;

const baseConfig = {
  baseUrl: "https://queryjudge.example.com",
  token: "tok_test_123",
  timeoutMs: 10_000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ApiClient", () => {
  it("joins GET paths, strips trailing base slashes, and serializes query values", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({ ...baseConfig, baseUrl: "https://queryjudge.example.com///" });
    const result = await client.request("GET", "/projects", {
      query: {
        page: 2,
        active: true,
        archived: false,
        skip: undefined,
        q: "a b",
      },
    });

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://queryjudge.example.com/v1/projects?page=2&active=true&archived=false&q=a+b",
    );
    expect(init.method).toBe("GET");
  });

  it("sends POST bodies through JSON.stringify byte-for-byte", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ imported: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient(baseConfig);
    const body = {
      name: 'quote " backslash \\ newline \n emoji 😀',
      nested: { text: "中文" },
    };
    await client.request("POST", "/queries/import", { body });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify(body));
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  });

  it("sends the bearer token in the authorization header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient(baseConfig);
    await client.request("GET", "/projects");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${baseConfig.token}`);
  });

  it("maps non-2xx responses to ApiError from the JSON error envelope or status fallback", async () => {
    const client = createClient(baseConfig);

    const issues = [{ path: ["name"], message: "Required" }];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ error: "forbidden", issues }, 403)),
    );
    const forbidden = await client.request("GET", "/projects").catch((err: unknown) => err);
    expect(forbidden).toBeInstanceOf(ApiError);
    expect(forbidden).toMatchObject({ status: 403, code: "forbidden", issues });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("upstream exploded", { status: 500 })),
    );
    const fallback = await client.request("GET", "/projects").catch((err: unknown) => err);
    expect(fallback).toBeInstanceOf(ApiError);
    expect(fallback).toMatchObject({ status: 500, code: "http_500" });
  });

  it("returns CSV text verbatim from requestText without JSON parsing", async () => {
    const csv = 'id,text\n1,"hello, world"\n2,中文 😀\n';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(csv, {
        status: 200,
        headers: { "content-type": "text/csv" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient(baseConfig);
    const text = await client.requestText("GET", "/exams/exam_1/labels.csv", {
      query: { include: "all" },
    });

    expect(text).toBe(csv);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://queryjudge.example.com/v1/exams/exam_1/labels.csv?include=all");
  });
});

describe("loadConfig", () => {
  it("requires base URL and token, validates timeout, and applies defaults", () => {
    expect(() => loadConfig({ QUERYJUDGE_API_TOKEN: validToken })).toThrow(
      /QUERYJUDGE_BASE_URL/,
    );
    expect(() => loadConfig({ QUERYJUDGE_BASE_URL: "https://queryjudge.example.com" })).toThrow(
      /QUERYJUDGE_API_TOKEN/,
    );

    const valid = {
      QUERYJUDGE_BASE_URL: "https://queryjudge.example.com",
      QUERYJUDGE_API_TOKEN: validToken,
    };
    expect(loadConfig(valid)).toEqual({
      baseUrl: "https://queryjudge.example.com",
      token: validToken,
      timeoutMs: 10_000,
      apiPrefix: "/v1",
    });

    for (const timeout of ["0", "-5", "1.5", "abc", ""]) {
      expect(() => loadConfig({ ...valid, QUERYJUDGE_TIMEOUT_MS: timeout })).toThrow(
        /QUERYJUDGE_TIMEOUT_MS/,
      );
    }

    expect(
      loadConfig({
        ...valid,
        QUERYJUDGE_BASE_URL: "https://queryjudge.example.com///",
        QUERYJUDGE_TIMEOUT_MS: "2500",
      }),
    ).toEqual({
      baseUrl: "https://queryjudge.example.com",
      token: validToken,
      timeoutMs: 2500,
      apiPrefix: "/v1",
    });

    expect(
      loadConfig({
        ...valid,
        QUERYJUDGE_API_PREFIX: "/api",
      }),
    ).toEqual({
      baseUrl: "https://queryjudge.example.com",
      token: validToken,
      timeoutMs: 10_000,
      apiPrefix: "/api",
    });

    expect(
      loadConfig({
        ...valid,
        QUERYJUDGE_API_PREFIX: "",
      }).apiPrefix,
    ).toBe("/v1");

    try {
      loadConfig({});
      expect.unreachable("loadConfig should throw when env is empty");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain("Claude Code");
      expect(message).toContain("Cursor");
      expect(message).toContain("Codex");
      expect(message).toContain("<your-token>");
      expect(message).toContain("QUERYJUDGE_API_PREFIX");
    }
  });

  it("rejects malformed tokens without echoing their value", () => {
    const base = { QUERYJUDGE_BASE_URL: "https://queryjudge.example.com" };
    const malformed = [
      `qj_${"a".repeat(63)}`,
      `qj_${"g".repeat(64)}`,
      `qj_${"a".repeat(64)}\nInjected: true`,
      `not-a-queryjudge-token-${"z".repeat(20)}`,
    ];

    for (const token of malformed) {
      try {
        loadConfig({ ...base, QUERYJUDGE_API_TOKEN: token });
        expect.unreachable("loadConfig should reject a malformed token");
      } catch (err) {
        const message = (err as Error).message;
        expect(message).toContain("QUERYJUDGE_API_TOKEN");
        expect(message).toMatch(/qj_.*64 hex/i);
        expect(message).not.toContain(token);
      }
    }
  });

  it("shows a Codex TOML example with the correct filename and section", () => {
    let message = "";
    try {
      loadConfig({});
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("~/.codex/config.toml");
    expect(message).toContain("[mcp_servers.queryjudge]");
    expect(message).not.toContain("~/.codex/config.json");
  });
});

describe("transport error redaction", () => {
  it("never exposes the configured token in a mapped transport error", async () => {
    const token = `qj_${"a".repeat(64)}`;
    const failure = new Error(
      `failed to construct request: authorization: Bearer ${token}`,
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure));

    const client = createClient({ ...baseConfig, token });
    const error = await client
      .request("GET", "/projects")
      .catch((err: unknown) => err);
    const result = toErrorResult(error);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("network_error");
    expect(result.content[0].text).not.toContain(token);
  });
});
