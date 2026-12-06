import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createClient } from "../src/index";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("transport", () => {
  it("joins apiPrefix, encodes query, and skips undefined", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const client = createClient({ baseUrl: "https://qj.example///", token: "t", fetch: fetchMock });

    await client.request("GET", "/projects", { query: { page: 2, skip: undefined, q: "a b" } });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://qj.example/v1/projects?page=2&q=a+b");
    expect(init.headers).toMatchObject({ authorization: "Bearer t" });
  });

  it("honors apiPrefix", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const client = createClient({
      baseUrl: "https://qj.example",
      token: "t",
      apiPrefix: "/api",
      fetch: fetchMock,
    });

    await client.request("GET", "/projects");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/api/projects");
  });

  it("normalizes a prefix without a leading slash or with a trailing slash", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const client = createClient({
      baseUrl: "https://qj.example",
      token: "t",
      apiPrefix: "api/",
      fetch: fetchMock,
    });

    await client.request("GET", "/projects");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/api/projects");
  });

  it("sends JSON bodies with a JSON content type", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.request("POST", "/rounds", { body: { name: "Round A" } });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://qj.example/v1/rounds");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ name: "Round A" }));
    expect(init.headers).toMatchObject({ "content-type": "application/json" });
  });

  it("maps the worker error envelope", async () => {
    const issues = [{ path: ["round_id"], message: "Round must be a draft" }];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: "round_not_draft", issues }, 409));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    const error = await client.request("POST", "/rounds/r1/start").catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "round_not_draft", issues });
  });

  it("falls back for non-JSON errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("bad gateway", { status: 502, headers: { "content-type": "text/plain" } }));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    const error = await client.request("GET", "/projects").catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, code: "http_502" });
  });

  it("rejects a 2xx html body as unexpected_html", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("<!doctype html><div id=app></div>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    const error = await client.request("GET", "/rounds/r1/metrics").catch((err: unknown) => err);

    expect(error).toMatchObject({ status: 200, code: "unexpected_html" });
    expect((error as Error).message).toContain("服务端可能早于 2.5.0");
    expect((error as Error).message).toContain("QUERYJUDGE_API_PREFIX=/api");
  });

  it("aborts requests that exceed the client timeout", async () => {
    const fetchMock = vi.fn(
      (_input: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const client = createClient({
      baseUrl: "https://qj.example",
      token: "qj_0123456789abcdef",
      timeoutMs: 5,
      fetch: fetchMock,
    });

    const error = await client.request("GET", "/projects").catch((err: unknown) => err);

    expect(error).toMatchObject({ name: "TimeoutError" });
  });

  it("honors a per-request timeout override", async () => {
    const fetchMock = vi.fn(
      (_input: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const client = createClient({
      baseUrl: "https://qj.example",
      token: "qj_0123456789abcdef",
      timeoutMs: 10_000,
      fetch: fetchMock,
    });

    const error = await client
      .request("GET", "/projects/p1/archive.tar.gz", { timeoutMs: 5 })
      .catch((err: unknown) => err);

    expect(error).toMatchObject({ name: "TimeoutError" });
  });

  it("redacts the token from transport errors", async () => {
    const token = "tok_secret_value";
    const fetchMock = vi.fn().mockRejectedValue(new Error(`request failed for ${token}`));
    const client = createClient({ baseUrl: "https://qj.example", token, fetch: fetchMock });

    const error = await client.request("GET", "/projects").catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("<redacted>");
    expect((error as Error).message).not.toContain(token);
  });

  it("redacts the token when a platform error has a read-only message", async () => {
    const token = "qj_0123456789abcdef";
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new DOMException(`aborted ${token}`, "AbortError"));
    const client = createClient({ baseUrl: "https://qj.example", token, fetch: fetchMock });

    const error = await client.request("GET", "/projects").catch((err: unknown) => err);

    expect(error).toMatchObject({ name: "AbortError" });
    expect((error as Error).message).toBe("aborted <redacted>");
  });

  it("returns text and bytes without JSON parsing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('id,text\n1,"hello, world"\n', {
          status: 200,
          headers: { "content-type": "text/csv" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
      );
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    const text = await client.requestText("GET", "/projects/p1/labels.csv");
    const bytes = await client.requestBytes("GET", "/projects/p1/archive.zip");

    expect(text).toBe('id,text\n1,"hello, world"\n');
    expect(bytes).toEqual(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]));
  });
});
