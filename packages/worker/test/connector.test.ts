/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, vi } from "vitest";
import {
  ConnectorError,
  fetchProducts,
  renderPathTemplate,
  renderTemplate,
  requestTplSchema,
  resolvePath,
  responseMapSchema,
  type FetchProductsRequest,
} from "@queryjudge/core/connector/rest";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

interface FetchCall {
  url: string;
  init: RequestInit;
}

function stubFetch(
  impl: (url: string, init: RequestInit) => Promise<Response> | Response,
): { fetchFn: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const initOrEmpty = init ?? {};
    calls.push({ url, init: initOrEmpty });
    return impl(url, initOrEmpty);
  }) as typeof fetch;
  return { fetchFn, calls };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function baseReq(
  overrides: Partial<FetchProductsRequest> = {},
): FetchProductsRequest {
  return {
    endpoint: "https://search.example.com",
    auth: { type: "none", name: "", value: "" },
    requestTpl: {
      method: "GET",
      path: "/search",
      headers: {},
      query_params: { q: "{{query}}" },
      body: null,
    },
    responseMap: {
      items: "$.items",
      fields: { product_id: "$.id", title: "$.title" },
    },
    queryText: "phone",
    topN: 20,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// renderTemplate
// ---------------------------------------------------------------------------

describe("renderTemplate", () => {
  it("replaces known placeholders", () => {
    expect(renderTemplate("/q/{{query}}/n/{{size}}", { query: "ab", size: "20" }))
      .toBe("/q/ab/n/20");
  });

  it("replaces every occurrence", () => {
    expect(renderTemplate("{{q}}-{{q}}", { q: "x" })).toBe("x-x");
  });

  it("substitutes values raw (no trimming, no encoding)", () => {
    expect(renderTemplate("{{q}}", { q: " foo & bar " })).toBe(" foo & bar ");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(renderTemplate("{{query}}/{{unknown}}", { query: "x" }))
      .toBe("x/{{unknown}}");
  });

  it("does not trim whitespace inside braces — `{{ q }}` is a distinct name", () => {
    expect(renderTemplate("{{ q }}", { q: "x" })).toBe("{{ q }}");
  });
});

describe("renderPathTemplate", () => {
  it("URL-encodes variable values but leaves literal template text as-is", () => {
    expect(
      renderPathTemplate("/idx/{{query}}/_search", { query: "a?b#c d" }),
    ).toBe("/idx/a%3Fb%23c%20d/_search");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(renderPathTemplate("/{{query}}/{{unknown}}", { query: "x y" })).toBe(
      "/x%20y/{{unknown}}",
    );
  });
});

// ---------------------------------------------------------------------------
// resolvePath
// ---------------------------------------------------------------------------

describe("resolvePath", () => {
  const data = {
    a: {
      b: [{ c: 1 }, { c: 2 }],
      "weird key": { d: "x" },
    },
    list: [10, 20],
  };

  it("resolves `$` to the document itself", () => {
    expect(resolvePath(data, "$")).toBe(data);
  });

  it("resolves dotted segments $.a.b.c style", () => {
    expect(resolvePath({ a: { b: { c: 42 } } }, "$.a.b.c")).toBe(42);
  });

  it("resolves numeric indexes $.a[0].b", () => {
    expect(resolvePath(data, "$.a.b[0].c")).toBe(1);
    expect(resolvePath(data, "$.list[1]")).toBe(20);
  });

  it("expands [*] over arrays, mapping the remaining path per element", () => {
    expect(resolvePath(data, "$.a.b[*].c")).toEqual([1, 2]);
  });

  it("resolves a trailing [*] to the array itself", () => {
    expect(resolvePath(data, "$.a.b[*]")).toEqual([{ c: 1 }, { c: 2 }]);
  });

  it("resolves bracket-quoted keys $['key']", () => {
    expect(resolvePath(data, "$['a']['weird key'].d")).toBe("x");
    expect(resolvePath(data, '$["list"][0]')).toBe(10);
  });

  it("returns undefined for missing keys, out-of-range indexes and non-object traversal", () => {
    expect(resolvePath(data, "$.a.nope")).toBeUndefined();
    expect(resolvePath(data, "$.list[9]")).toBeUndefined();
    expect(resolvePath(data, "$.list[0].deeper")).toBeUndefined();
    expect(resolvePath(null, "$.a")).toBeUndefined();
  });

  it("returns undefined for key access on arrays (use [n] or [*])", () => {
    expect(resolvePath(data, "$.list.length")).toBeUndefined();
  });

  it("returns undefined when [*] is applied to a non-array", () => {
    expect(resolvePath({ a: 1 }, "$.a[*]")).toBeUndefined();
  });

  it("throws on paths not starting with $", () => {
    expect(() => resolvePath(data, "a.b")).toThrow();
  });

  it("throws on malformed bracket segments", () => {
    expect(() => resolvePath(data, "$.a[abc]")).toThrow();
    expect(() => resolvePath(data, "$.a[0")).toThrow();
  });
});

// ---------------------------------------------------------------------------
// zod schemas (Task 4 CRUD reuses these)
// ---------------------------------------------------------------------------

describe("requestTplSchema / responseMapSchema", () => {
  it("accepts a minimal GET template and fills defaults", () => {
    const parsed = requestTplSchema.parse({ method: "GET" });
    expect(parsed).toEqual({
      method: "GET",
      path: "",
      headers: {},
      query_params: {},
      body: null,
    });
  });

  it("rejects unsupported methods", () => {
    expect(requestTplSchema.safeParse({ method: "DELETE" }).success).toBe(false);
  });

  it("requires items and fields.product_id", () => {
    expect(responseMapSchema.safeParse({ fields: { product_id: "$.id" } }).success)
      .toBe(false);
    expect(responseMapSchema.safeParse({ items: "$.docs", fields: {} }).success)
      .toBe(false);
    expect(
      responseMapSchema.safeParse({ items: "$.docs", fields: { product_id: "$.id" } })
        .success,
    ).toBe(true);
  });

  it("requires mapping paths to start with $", () => {
    const result = responseMapSchema.safeParse({
      items: "docs",
      fields: { product_id: "$.id" },
    });
    expect(result.success).toBe(false);
  });

  it("rejects syntactically malformed mapping paths at validation time", () => {
    expect(
      responseMapSchema.safeParse({
        items: "$.a[abc]",
        fields: { product_id: "$.id" },
      }).success,
    ).toBe(false);
    expect(
      responseMapSchema.safeParse({
        items: "$.hits.hits",
        fields: { product_id: "$._id", attrs: { t: "$._source.title" } },
      }).success,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// fetchProducts — request assembly
// ---------------------------------------------------------------------------

describe("fetchProducts request assembly", () => {
  it("GET: renders query_params and URL-encodes them via URLSearchParams", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(fetchFn, baseReq({ queryText: "phone & tablet" }));
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe("https://search.example.com/search");
    expect(url.searchParams.get("q")).toBe("phone & tablet");
    expect(calls[0].init.method).toBe("GET");
    expect(calls[0].init.body).toBeUndefined();
  });

  it("GET: renders the path template and ignores the body template", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(
      fetchFn,
      baseReq({
        requestTpl: {
          method: "GET",
          path: "/idx/{{query}}/_search",
          headers: {},
          query_params: {},
          body: "should-not-be-sent",
        },
      }),
    );
    expect(calls[0].url).toBe("https://search.example.com/idx/phone/_search");
    expect(calls[0].init.body).toBeUndefined();
  });

  it("GET: URL-encodes path variables so a query with ? # space cannot break the URL", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(
      fetchFn,
      baseReq({
        queryText: "a?b#c d",
        requestTpl: {
          method: "GET",
          path: "/idx/{{query}}/_search",
          headers: {},
          query_params: { q: "{{query}}" },
          body: null,
        },
      }),
    );
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/idx/a%3Fb%23c%20d/_search");
    // The real query string starts at the single `?` after the path; params
    // are appended with `?` (not `&` glued onto a fake in-path query).
    expect(calls[0].url.split("?")).toHaveLength(2);
    expect(url.searchParams.get("q")).toBe("a?b#c d");
  });

  it("POST: {{query_json}} produces valid JSON for quotes/backslashes/newlines and defaults content-type to JSON", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    const queryText = 'phone "pro" \\ max\n500';
    await fetchProducts(
      fetchFn,
      baseReq({
        queryText,
        topN: 15,
        requestTpl: {
          method: "POST",
          path: "/_search",
          headers: {},
          query_params: {},
          body: '{"q":"{{query_json}}","size":{{size}},"from":{{offset}}}',
        },
      }),
    );
    expect(calls[0].init.method).toBe("POST");
    const parsed = JSON.parse(calls[0].init.body as string) as {
      q: string;
      size: number;
      from: number;
    };
    expect(parsed).toEqual({ q: queryText, size: 15, from: 0 });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("POST: {{query}} in the body is still substituted raw (back-compat; may break JSON)", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(
      fetchFn,
      baseReq({
        queryText: "phone & tablet",
        requestTpl: {
          method: "POST",
          path: "",
          headers: {},
          query_params: {},
          body: "q={{query}}",
        },
      }),
    );
    expect(calls[0].init.body).toBe("q=phone & tablet");
  });

  it("POST: renders header values and does not override an explicit content-type", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(
      fetchFn,
      baseReq({
        requestTpl: {
          method: "POST",
          path: "",
          headers: { "content-type": "application/x-ndjson", "x-q": "{{query}}" },
          query_params: {},
          body: "{{query}}",
        },
      }),
    );
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/x-ndjson");
    expect(headers["x-q"]).toBe("phone");
  });

  it("auth type=header injects the credential as a header", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(
      fetchFn,
      baseReq({
        auth: { type: "header", name: "Authorization", value: "Bearer sekret" },
      }),
    );
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sekret");
  });

  it("auth type=query injects the credential as a query parameter", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(
      fetchFn,
      baseReq({ auth: { type: "query", name: "api_key", value: "sekret" } }),
    );
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("api_key")).toBe("sekret");
  });

  it("appends query params with & when the endpoint already has a query string", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse({ items: [] }));
    await fetchProducts(
      fetchFn,
      baseReq({ endpoint: "https://search.example.com/search?pretty=true", requestTpl: { method: "GET", path: "", headers: {}, query_params: { q: "{{query}}" }, body: null } }),
    );
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("pretty")).toBe("true");
    expect(url.searchParams.get("q")).toBe("phone");
  });
});

// ---------------------------------------------------------------------------
// fetchProducts — error paths
// ---------------------------------------------------------------------------

describe("fetchProducts error paths", () => {
  it("non-2xx → ConnectorError http_error carrying the status", async () => {
    const { fetchFn } = stubFetch(() => jsonResponse({ error: "nope" }, 503));
    await expect(fetchProducts(fetchFn, baseReq())).rejects.toMatchObject({
      name: "ConnectorError",
      code: "http_error",
      status: 503,
    });
  });

  it("http_error message does not contain the auth value", async () => {
    const { fetchFn } = stubFetch(() => jsonResponse({}, 401));
    const err = await fetchProducts(
      fetchFn,
      baseReq({ auth: { type: "header", name: "Authorization", value: "sekret-token" } }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectorError);
    expect((err as ConnectorError).message).not.toContain("sekret-token");
  });

  it("fetch failure → ConnectorError fetch_failed with the reason", async () => {
    const { fetchFn } = stubFetch(() => {
      throw new Error("boom network");
    });
    await expect(fetchProducts(fetchFn, baseReq())).rejects.toMatchObject({
      name: "ConnectorError",
      code: "fetch_failed",
    });
    await expect(
      fetchProducts(
        (() => {
          throw new Error("boom network");
        }) as unknown as typeof fetch,
        baseReq(),
      ),
    ).rejects.toThrow(/boom network/);
  });

  it("fetch_failed message never leaks the auth value", async () => {
    const { fetchFn } = stubFetch((url) => {
      // A failing client may include the URL — which carries the query auth —
      // in its error message.
      throw new Error(`failed fetching ${url}`);
    });
    const err = await fetchProducts(
      fetchFn,
      baseReq({ auth: { type: "query", name: "api_key", value: "sekret-token" } }),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "fetch_failed" });
    expect((err as ConnectorError).message).not.toContain("sekret-token");
  });

  it("fetch_failed redacts raw, %20-encoded and +-encoded forms of a special-char credential", async () => {
    const secret = "key with space&100%中文";
    const formEncoded = new URLSearchParams({ "": secret })
      .toString()
      .slice(1); // space → `+`
    const { fetchFn } = stubFetch((url) => {
      // Simulate a client echoing every form the secret can take in a URL:
      // the assembled URL (URLSearchParams `+` form), a %20-encoded URL and
      // the raw header value.
      throw new Error(`failed: ${url} | ${encodeURIComponent(secret)} | ${secret}`);
    });
    const err = await fetchProducts(
      fetchFn,
      baseReq({ auth: { type: "query", name: "api_key", value: secret } }),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "fetch_failed" });
    const message = (err as ConnectorError).message;
    expect(message).not.toContain(secret);
    expect(message).not.toContain(encodeURIComponent(secret));
    expect(message).not.toContain(formEncoded);
    expect(message).toContain("[redacted]");
  });

  it("times out after 10s → ConnectorError fetch_failed", async () => {
    vi.useFakeTimers();
    try {
      const { fetchFn } = stubFetch(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("The operation was aborted.", "AbortError")),
            );
          }),
      );
      const promise = fetchProducts(fetchFn, baseReq());
      const assertion = expect(promise).rejects.toMatchObject({
        name: "ConnectorError",
        code: "fetch_failed",
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("timeout also covers a stalled response body → ConnectorError fetch_failed", async () => {
    vi.useFakeTimers();
    try {
      const { fetchFn } = stubFetch((_url, init) => {
        // Headers arrive immediately, but the body read never completes on
        // its own: it only settles when the abort signal fires. With the
        // old clear-on-headers behavior this promise would hang forever.
        return {
          ok: true,
          status: 200,
          json: () =>
            new Promise<unknown>((_resolve, reject) => {
              init.signal?.addEventListener("abort", () =>
                reject(new DOMException("The operation was aborted.", "AbortError")),
              );
            }),
        } as unknown as Response;
      });
      const promise = fetchProducts(fetchFn, baseReq());
      const assertion = expect(promise).rejects.toMatchObject({
        name: "ConnectorError",
        code: "fetch_failed",
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("non-JSON response → ConnectorError invalid_json", async () => {
    const { fetchFn } = stubFetch(
      () => new Response("<html>not json</html>", { status: 200 }),
    );
    await expect(fetchProducts(fetchFn, baseReq())).rejects.toMatchObject({
      name: "ConnectorError",
      code: "invalid_json",
    });
  });

  it("items path missing or not an array → ConnectorError mapping_error naming the path", async () => {
    const missing = stubFetch(() => jsonResponse({ other: [] }));
    await expect(fetchProducts(missing.fetchFn, baseReq())).rejects.toMatchObject({
      name: "ConnectorError",
      code: "mapping_error",
    });
    await expect(fetchProducts(missing.fetchFn, baseReq())).rejects.toThrow(
      /\$\.items/,
    );

    const notArray = stubFetch(() => jsonResponse({ items: { a: 1 } }));
    await expect(fetchProducts(notArray.fetchFn, baseReq())).rejects.toMatchObject({
      code: "mapping_error",
    });
  });

  it("invalid requestTpl / responseMap → ConnectorError invalid_config", async () => {
    const { fetchFn } = stubFetch(() => jsonResponse({ items: [] }));
    await expect(
      fetchProducts(fetchFn, baseReq({ requestTpl: { method: "DELETE" } })),
    ).rejects.toMatchObject({ name: "ConnectorError", code: "invalid_config" });
    await expect(
      fetchProducts(fetchFn, baseReq({ responseMap: { fields: {} } })),
    ).rejects.toMatchObject({ code: "invalid_config" });
  });
});

// ---------------------------------------------------------------------------
// fetchProducts — response mapping
// ---------------------------------------------------------------------------

describe("fetchProducts response mapping", () => {
  it("empty items array is legal → []", async () => {
    const { fetchFn } = stubFetch(() => jsonResponse({ items: [] }));
    await expect(fetchProducts(fetchFn, baseReq())).resolves.toEqual([]);
  });

  it("missing optional fields map to null", async () => {
    const { fetchFn } = stubFetch(() =>
      jsonResponse({ items: [{ id: "p1" }] }),
    );
    const [product] = await fetchProducts(fetchFn, baseReq());
    expect(product).toEqual({
      product_id: "p1",
      title: null,
      category: null,
      image_url: null,
      price: null,
      attrs: null,
      rank: 1,
    });
  });

  it("coerces numbers/booleans via String() and maps objects to null", async () => {
    const { fetchFn } = stubFetch(() =>
      jsonResponse({
        items: [
          { id: 7, title: { nested: true }, price: 99.5, in_stock: true },
        ],
      }),
    );
    const req = baseReq({
      responseMap: {
        items: "$.items",
        fields: {
          product_id: "$.id",
          title: "$.title",
          price: "$.price",
          category: "$.in_stock",
        },
      },
    });
    const [product] = await fetchProducts(fetchFn, req);
    expect(product.product_id).toBe("7");
    expect(product.title).toBeNull(); // object is not coerced
    expect(product.price).toBe("99.5");
    expect(product.category).toBe("true");
  });

  it("skips items with missing/empty product_id and renumbers rank", async () => {
    const { fetchFn } = stubFetch(() =>
      jsonResponse({ items: [{ id: "p1" }, { title: "no id" }, { id: "" }, { id: "p2" }] }),
    );
    const products = await fetchProducts(fetchFn, baseReq());
    expect(products.map((p) => p.product_id)).toEqual(["p1", "p2"]);
    expect(products.map((p) => p.rank)).toEqual([1, 2]);
  });

  it("dedupes repeated product_id keeping the first occurrence", async () => {
    const { fetchFn } = stubFetch(() =>
      jsonResponse({
        items: [
          { id: "p1", title: "first" },
          { id: "p2", title: "second" },
          { id: "p1", title: "dupe" },
          { id: "p3", title: "third" },
        ],
      }),
    );
    const products = await fetchProducts(fetchFn, baseReq());
    expect(products.map((p) => [p.product_id, p.title, p.rank])).toEqual([
      ["p1", "first", 1],
      ["p2", "second", 2],
      ["p3", "third", 3],
    ]);
  });

  it("truncates to topN items", async () => {
    const { fetchFn } = stubFetch(() =>
      jsonResponse({ items: [{ id: "a" }, { id: "b" }, { id: "c" }] }),
    );
    const products = await fetchProducts(fetchFn, baseReq({ topN: 2 }));
    expect(products.map((p) => p.product_id)).toEqual(["a", "b"]);
  });

  it("extracts attrs via the attrs path map (missing → null per key)", async () => {
    const { fetchFn } = stubFetch(() =>
      jsonResponse({ items: [{ id: "p1", spec: { color: "red" } }] }),
    );
    const [product] = await fetchProducts(
      fetchFn,
      baseReq({
        responseMap: {
          items: "$.items",
          fields: {
            product_id: "$.id",
            attrs: { color: "$.spec.color", size: "$.spec.size" },
          },
        },
      }),
    );
    expect(product.attrs).toEqual({ color: "red", size: null });
  });
});

// ---------------------------------------------------------------------------
// fetchProducts — preset-shaped fixtures (Review Focus 5)
// ---------------------------------------------------------------------------

describe("fetchProducts with ES / Solr shaped payloads", () => {
  const esFixture = {
    hits: {
      hits: [
        { _id: "p1", _source: { title: "Phone 1", price: 99, category: "phones" } },
        { _id: "p2", _source: { title: "Phone 2", price: 199 } },
      ],
    },
  };
  const esReq = baseReq({
    endpoint: "https://es.example.com",
    queryText: "phone",
    topN: 20,
    requestTpl: {
      method: "POST",
      path: "/products/_search",
      headers: {},
      query_params: {},
      body: '{"query":{"match":{"title":"{{query_json}}"}},"size":{{size}}}',
    },
    responseMap: {
      items: "$.hits.hits",
      fields: {
        product_id: "$._id",
        title: "$._source.title",
        price: "$._source.price",
        category: "$._source.category",
        image_url: "$._source.image",
      },
    },
  });

  it("Elasticsearch: renders the POST body and extracts hits.hits[*]._source", async () => {
    const { fetchFn, calls } = stubFetch(() => jsonResponse(esFixture));
    const products = await fetchProducts(fetchFn, esReq);
    expect(calls[0].url).toBe("https://es.example.com/products/_search");
    expect(calls[0].init.body).toBe(
      '{"query":{"match":{"title":"phone"}},"size":20}',
    );
    expect(products).toEqual([
      {
        product_id: "p1",
        title: "Phone 1",
        category: "phones",
        image_url: null,
        price: "99",
        attrs: null,
        rank: 1,
      },
      {
        product_id: "p2",
        title: "Phone 2",
        category: null,
        image_url: null,
        price: "199",
        attrs: null,
        rank: 2,
      },
    ]);
  });

  it("Solr: renders query params and extracts response.docs[*]", async () => {
    const solrFixture = {
      response: {
        docs: [
          { id: "p1", title: "Doc 1", price_cents: 9900 },
          { id: "p2", title: "Doc 2" },
        ],
      },
    };
    const { fetchFn, calls } = stubFetch(() => jsonResponse(solrFixture));
    const products = await fetchProducts(
      fetchFn,
      baseReq({
        endpoint: "https://solr.example.com/solr/products/select",
        requestTpl: {
          method: "GET",
          path: "",
          headers: {},
          query_params: { q: "{{query}}", rows: "{{size}}", wt: "json" },
          body: null,
        },
        responseMap: {
          items: "$.response.docs",
          fields: {
            product_id: "$.id",
            title: "$.title",
            price: "$.price_cents",
          },
        },
      }),
    );
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("q")).toBe("phone");
    expect(url.searchParams.get("rows")).toBe("20");
    expect(products.map((p) => [p.product_id, p.title, p.price, p.rank])).toEqual([
      ["p1", "Doc 1", "9900", 1],
      ["p2", "Doc 2", null, 2],
    ]);
  });
});
