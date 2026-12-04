import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../src/client.js";
import { loadConfig } from "../src/config.js";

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

    const client = new ApiClient({ ...baseConfig, baseUrl: "https://queryjudge.example.com///" });
    const result = await client.request("GET", "/v1/projects", {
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

    const client = new ApiClient(baseConfig);
    const body = {
      name: 'quote " backslash \\ newline \n emoji 😀',
      nested: { text: "中文" },
    };
    await client.request("POST", "/v1/queries/import", { body });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify(body));
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  });

  it("sends the bearer token in the authorization header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new ApiClient(baseConfig);
    await client.request("GET", "/v1/projects");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${baseConfig.token}`);
  });

  it("maps non-2xx responses to ApiError from the JSON error envelope or status fallback", async () => {
    const client = new ApiClient(baseConfig);

    const issues = [{ path: ["name"], message: "Required" }];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ error: "forbidden", issues }, 403)),
    );
    const forbidden = await client.request("GET", "/v1/projects").catch((err: unknown) => err);
    expect(forbidden).toBeInstanceOf(ApiError);
    expect(forbidden).toMatchObject({ status: 403, code: "forbidden", issues });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("upstream exploded", { status: 500 })),
    );
    const fallback = await client.request("GET", "/v1/projects").catch((err: unknown) => err);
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

    const client = new ApiClient(baseConfig);
    const text = await client.requestText("GET", "/v1/exams/exam_1/labels.csv", {
      query: { include: "all" },
    });

    expect(text).toBe(csv);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://queryjudge.example.com/v1/exams/exam_1/labels.csv?include=all");
  });
});

describe("loadConfig", () => {
  it("requires base URL and token, validates timeout, and applies defaults", () => {
    expect(() => loadConfig({ QUERYJUDGE_API_TOKEN: "tok" })).toThrow(/QUERYJUDGE_BASE_URL/);
    expect(() => loadConfig({ QUERYJUDGE_BASE_URL: "https://queryjudge.example.com" })).toThrow(
      /QUERYJUDGE_API_TOKEN/,
    );

    const valid = {
      QUERYJUDGE_BASE_URL: "https://queryjudge.example.com",
      QUERYJUDGE_API_TOKEN: "tok",
    };
    expect(loadConfig(valid)).toEqual({
      baseUrl: "https://queryjudge.example.com",
      token: "tok",
      timeoutMs: 10_000,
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
      token: "tok",
      timeoutMs: 2500,
    });

    try {
      loadConfig({});
      expect.unreachable("loadConfig should throw when env is empty");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain("Claude Code");
      expect(message).toContain("Cursor");
      expect(message).toContain("Codex");
      expect(message).toContain("<your-token>");
    }
  });
});
