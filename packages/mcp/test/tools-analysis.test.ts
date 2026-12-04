import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiClient } from "../src/client.js";
import { analysisTools } from "../src/tools/analysis.js";
import type { ToolDef } from "../src/tools/types.js";

const baseConfig = {
  baseUrl: "https://queryjudge.example.com",
  token: "tok_test_123",
  timeoutMs: 10_000,
};

function findTool(name: string): ToolDef {
  const tool = analysisTools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`missing tool: ${name}`);
  }
  return tool;
}

function mockClient(): {
  client: ApiClient;
  request: ReturnType<typeof vi.fn>;
  requestText: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn().mockResolvedValue({ ok: true });
  const requestText = vi.fn().mockResolvedValue("csv text");
  return {
    client: { request, requestText } as unknown as ApiClient,
    request,
    requestText,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface RequestCase {
  name: string;
  args: Record<string, unknown>;
  method: string;
  path: string;
  query: Record<string, string | number | boolean> | undefined;
}

// The seven JSON tools. CSV tools are covered separately so their tests can
// prove they use requestText instead of request.
const requestCases: RequestCase[] = [
  {
    name: "get_round_metrics",
    args: { round_id: "r1" },
    method: "GET",
    path: "/api/rounds/r1/metrics",
    query: undefined,
  },
  {
    name: "get_round_metrics",
    args: {
      round_id: "r1",
      k: "5,10",
      gain: "linear",
      weight: "none",
      relevance_threshold: 2,
    },
    method: "GET",
    path: "/api/rounds/r1/metrics",
    query: {
      k: "5,10",
      gain: "linear",
      weight: "none",
      relevance_threshold: 2,
    },
  },
  {
    name: "compare_rounds",
    args: { round_a: "r1", round_b: "r2" },
    method: "GET",
    path: "/api/rounds/r1/compare/r2",
    query: undefined,
  },
  {
    name: "compare_rounds",
    args: { round_a: "r1", round_b: "r2", k: 20 },
    method: "GET",
    path: "/api/rounds/r1/compare/r2",
    query: { k: 20 },
  },
  {
    name: "get_query_judgments",
    args: { round_id: "r1", query_id: "q1" },
    method: "GET",
    path: "/api/rounds/r1/queries/q1/judgments",
    query: undefined,
  },
  {
    name: "get_round_qc",
    args: { round_id: "r1" },
    method: "GET",
    path: "/api/rounds/r1/qc",
    query: undefined,
  },
  {
    name: "get_performance",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/performance",
    query: undefined,
  },
  {
    name: "get_performance",
    args: {
      project_id: "p1",
      from: 1_700_000_000,
      to: 1_800_000_000,
      round_id: "r1",
    },
    method: "GET",
    path: "/api/projects/p1/performance",
    query: {
      from: 1_700_000_000,
      to: 1_800_000_000,
      round_id: "r1",
    },
  },
  {
    name: "search_judgments",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/judgments",
    query: undefined,
  },
  {
    name: "search_judgments",
    args: { project_id: "p1", user_id: "u1", round_id: "r1", limit: 5, offset: 10 },
    method: "GET",
    path: "/api/projects/p1/judgments",
    query: { user_id: "u1", round_id: "r1", limit: 5, offset: 10 },
  },
  {
    name: "list_audit_logs",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/audit-logs",
    query: undefined,
  },
  {
    name: "list_audit_logs",
    args: {
      project_id: "p1",
      action: "export.labels",
      entity: "project",
      from: 1_700_000_000,
      to: 1_800_000_000,
      page: 2,
    },
    method: "GET",
    path: "/api/projects/p1/audit-logs",
    query: {
      action: "export.labels",
      entity: "project",
      from: 1_700_000_000,
      to: 1_800_000_000,
      page: 2,
    },
  },
];

interface CsvCase {
  name: string;
  args: Record<string, unknown>;
  method: string;
  path: string;
  query: Record<string, string | number | boolean> | undefined;
}

const csvCases: CsvCase[] = [
  {
    name: "get_performance_csv",
    args: {
      project_id: "p1",
      from: 1_700_000_000,
      to: 1_800_000_000,
      round_id: "r1",
    },
    method: "GET",
    path: "/api/projects/p1/performance.csv",
    query: {
      from: 1_700_000_000,
      to: 1_800_000_000,
      round_id: "r1",
    },
  },
  {
    name: "export_labels_csv",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/labels.csv",
    query: undefined,
  },
];

describe("analysisTools request construction", () => {
  it.each(requestCases)(
    "$name calls $method $path",
    async ({ name, args, method, path, query }) => {
      const { client, request } = mockClient();

      const result = await findTool(name).handler(client, args);

      expect(request).toHaveBeenCalledWith(method, path, {
        query,
        body: undefined,
      });
      expect(result).toEqual({ ok: true });
    },
  );

  it.each(csvCases)(
    "$name streams raw CSV through requestText",
    async ({ name, args, method, path, query }) => {
      const { client, request, requestText } = mockClient();

      const result = await findTool(name).handler(client, args);

      expect(requestText).toHaveBeenCalledWith(method, path, { query });
      expect(request).not.toHaveBeenCalled();
      expect(result).toBe("csv text");
    },
  );

  it.each(csvCases)(
    "$name returns the CSV body without JSON parsing",
    async ({ name, args }) => {
      const csv = 'RATERS\nuser_id,name\n"u,1","Title, with comma" 中文 😀\n';
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(csv, {
          status: 200,
          headers: { "content-type": "text/csv; charset=utf-8" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const parseSpy = vi.spyOn(JSON, "parse");

      const client = new ApiClient(baseConfig);
      const result = await findTool(name).handler(client, args);

      expect(result).toBe(csv);
      expect(parseSpy).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("encodes path ids before joining them", async () => {
    const { client, request } = mockClient();

    await findTool("get_query_judgments").handler(client, {
      round_id: "r/1?#",
      query_id: "q/2",
    });

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/api/rounds/r%2F1%3F%23/queries/q%2F2/judgments",
      { query: undefined, body: undefined },
    );
  });

  it("exports exactly the nine analysis tools in table order", () => {
    expect(analysisTools.map((tool) => tool.name)).toEqual([
      "get_round_metrics",
      "compare_rounds",
      "get_query_judgments",
      "get_round_qc",
      "get_performance",
      "get_performance_csv",
      "search_judgments",
      "export_labels_csv",
      "list_audit_logs",
    ]);
  });
});

describe("analysisTools schemas", () => {
  const rejected: Array<{
    name: string;
    args: Record<string, unknown>;
    key: string;
  }> = [
    { name: "get_round_metrics", args: {}, key: "round_id" },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", k: "five" },
      key: "k",
    },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", k: "" },
      key: "k",
    },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", k: "5,0" },
      key: "k",
    },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", relevance_threshold: "" },
      key: "relevance_threshold",
    },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", relevance_threshold: "1e1" },
      key: "relevance_threshold",
    },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", gain: "sqrt" },
      key: "gain",
    },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", weight: "uniform" },
      key: "weight",
    },
    {
      name: "get_round_metrics",
      args: { round_id: "r1", relevance_threshold: -1 },
      key: "relevance_threshold",
    },
    { name: "compare_rounds", args: { round_a: "r1" }, key: "round_b" },
    {
      name: "compare_rounds",
      args: { round_a: "r1", round_b: "r2", k: 0 },
      key: "k",
    },
    {
      name: "compare_rounds",
      args: { round_a: "r1", round_b: "r2", k: "" },
      key: "k",
    },
    {
      name: "compare_rounds",
      args: { round_a: "r1", round_b: "r2", k: "1e1" },
      key: "k",
    },
    {
      name: "get_query_judgments",
      args: { round_id: "r1" },
      key: "query_id",
    },
    { name: "get_round_qc", args: {}, key: "round_id" },
    { name: "get_performance", args: {}, key: "project_id" },
    { name: "get_performance_csv", args: {}, key: "project_id" },
    {
      name: "search_judgments",
      args: { project_id: "p1", limit: 0 },
      key: "limit",
    },
    {
      name: "search_judgments",
      args: { project_id: "p1", limit: 101 },
      key: "limit",
    },
    {
      name: "search_judgments",
      args: { project_id: "p1", offset: -1 },
      key: "offset",
    },
    { name: "export_labels_csv", args: {}, key: "project_id" },
    { name: "list_audit_logs", args: {}, key: "project_id" },
  ];

  it.each(rejected)("$name rejects invalid $key", ({ name, args, key }) => {
    const parsed = z.object(findTool(name).schema).safeParse(args);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.path.includes(key))).toBe(
        true,
      );
    }
  });

  it("accepts the documented query parameters", () => {
    expect(
      z
        .object(findTool("get_round_metrics").schema)
        .safeParse({
          round_id: "r1",
          k: "5,10,20",
          gain: "exp",
          weight: "frequency",
          relevance_threshold: 2,
        }).success,
    ).toBe(true);
    expect(
      z
        .object(findTool("compare_rounds").schema)
        .safeParse({ round_a: "r1", round_b: "r2", k: 10 }).success,
    ).toBe(true);
    expect(
      z
        .object(findTool("get_performance").schema)
        .safeParse({
          project_id: "p1",
          from: 1_700_000_000,
          to: 1_800_000_000,
          round_id: "r1",
        }).success,
    ).toBe(true);
    expect(
      z
        .object(findTool("search_judgments").schema)
        .safeParse({ project_id: "p1", limit: 20, offset: 0 }).success,
    ).toBe(true);
    expect(
      z
        .object(findTool("list_audit_logs").schema)
        .safeParse({ project_id: "p1", action: "export.labels", page: 3 })
        .success,
    ).toBe(true);
  });

  it("does not normalize empty or exponent metric values into valid requests", () => {
    const metrics = z.object(findTool("get_round_metrics").schema);
    for (const value of ["", "1e1"]) {
      expect(
        metrics.safeParse({ round_id: "r1", relevance_threshold: value }).success,
      ).toBe(false);
      expect(metrics.safeParse({ round_id: "r1", k: value }).success).toBe(
        false,
      );
    }

    const compare = z.object(findTool("compare_rounds").schema);
    for (const value of ["", "1e1"]) {
      expect(
        compare.safeParse({ round_a: "r1", round_b: "r2", k: value }).success,
      ).toBe(false);
    }
  });

  it("performance tools accept the worker's lenient from/to domain", () => {
    for (const name of ["get_performance", "get_performance_csv"]) {
      const schema = z.object(findTool(name).schema);
      for (const filters of [
        { from: "abc" },
        { from: "" },
        { to: "" },
        { from: -1, to: 1.5 },
        { from: "1e3", to: "123abc" },
      ]) {
        const parsed = schema.safeParse({ project_id: "p1", ...filters });
        expect(parsed.success).toBe(true);
        if (parsed.success) {
          // The schema must neither reject nor coerce a value the endpoint
          // accepts; the worker alone decides whether to disable the filter.
          expect(parsed.data).toMatchObject(filters);
        }
      }
    }
  });

  it("list_audit_logs accepts lenient timestamps and invalid pages", () => {
    const schema = z.object(findTool("list_audit_logs").schema);
    for (const filters of [
      { from: "123abc" },
      { to: "-5" },
      { from: "" },
      { from: "1e3" },
      { page: 0 },
      { page: -1 },
      { page: "2abc" },
      { page: 1.5 },
    ]) {
      const parsed = schema.safeParse({ project_id: "p1", ...filters });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toMatchObject(filters);
      }
    }
  });
});

describe("analysisTools parse-then-handler pass-through", () => {
  it("get_performance forwards lenient from/to verbatim (empty stays empty)", async () => {
    const parsed = z
      .object(findTool("get_performance").schema)
      .parse({ project_id: "p1", from: "abc", to: "", round_id: "r1" });
    const { client, request } = mockClient();

    await findTool("get_performance").handler(client, parsed);

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/api/projects/p1/performance",
      {
        query: { from: "abc", to: "", round_id: "r1" },
        body: undefined,
      },
    );
    const query = (request.mock.calls[0][2] as {
      query: Record<string, unknown>;
    }).query;
    expect(query.to).toBe("");
    expect(query.to).not.toBe(0);
  });

  it("get_performance_csv forwards lenient from/to verbatim", async () => {
    const parsed = z
      .object(findTool("get_performance_csv").schema)
      .parse({ project_id: "p1", from: "123abc", to: -1 });
    const { client, request, requestText } = mockClient();

    await findTool("get_performance_csv").handler(client, parsed);

    expect(requestText).toHaveBeenCalledWith(
      "GET",
      "/api/projects/p1/performance.csv",
      { query: { from: "123abc", to: -1 } },
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("list_audit_logs forwards lenient timestamps and page verbatim", async () => {
    const parsed = z
      .object(findTool("list_audit_logs").schema)
      .parse({ project_id: "p1", from: "1e3", to: "-5", page: 0 });
    const { client, request } = mockClient();

    await findTool("list_audit_logs").handler(client, parsed);

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/api/projects/p1/audit-logs",
      {
        query: { from: "1e3", to: "-5", page: 0 },
        body: undefined,
      },
    );
    const query = (request.mock.calls[0][2] as {
      query: Record<string, unknown>;
    }).query;
    // The worker, not the MCP schema, falls back to page 1.
    expect(query.page).toBe(0);
  });

  it("list_audit_logs forwards a numeric-prefix page unchanged", async () => {
    const parsed = z
      .object(findTool("list_audit_logs").schema)
      .parse({ project_id: "p1", page: "2abc" });
    const { client, request } = mockClient();

    await findTool("list_audit_logs").handler(client, parsed);

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/api/projects/p1/audit-logs",
      { query: { page: "2abc" }, body: undefined },
    );
    const query = (request.mock.calls[0][2] as {
      query: Record<string, unknown>;
    }).query;
    // Not parseInt'd to 2 on the MCP side.
    expect(query.page).toBe("2abc");
  });

  it("get_round_metrics forwards numeric strings verbatim instead of coercing", async () => {
    const parsed = z.object(findTool("get_round_metrics").schema).parse({
      round_id: "r1",
      k: "5,10",
      relevance_threshold: "2",
    });
    const { client, request } = mockClient();

    await findTool("get_round_metrics").handler(client, parsed);

    expect(request).toHaveBeenCalledWith("GET", "/api/rounds/r1/metrics", {
      query: { k: "5,10", relevance_threshold: "2" },
      body: undefined,
    });
    const query = (request.mock.calls[0][2] as {
      query: Record<string, unknown>;
    }).query;
    expect(query.k).toBe("5,10");
    expect(query.relevance_threshold).toBe("2");
    expect(query.relevance_threshold).not.toBe(2);
  });

  it("compare_rounds forwards a numeric-string k verbatim instead of coercing", async () => {
    const parsed = z.object(findTool("compare_rounds").schema).parse({
      round_a: "r1",
      round_b: "r2",
      k: "10",
    });
    const { client, request } = mockClient();

    await findTool("compare_rounds").handler(client, parsed);

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/api/rounds/r1/compare/r2",
      { query: { k: "10" }, body: undefined },
    );
    const query = (request.mock.calls[0][2] as {
      query: Record<string, unknown>;
    }).query;
    expect(query.k).toBe("10");
    expect(query.k).not.toBe(10);
  });
});

describe("analysisTools descriptions", () => {
  it("every description states the endpoint's role requirement", () => {
    for (const tool of analysisTools) {
      expect(tool.description).toMatch(
        /tenant_admin|project_manager|authenticated/i,
      );
    }
  });

  it("management tools name the manager roles and pass 403 through", () => {
    for (const name of [
      "get_round_metrics",
      "compare_rounds",
      "get_query_judgments",
      "get_round_qc",
      "get_performance",
      "get_performance_csv",
      "search_judgments",
      "list_audit_logs",
    ]) {
      const description = findTool(name).description;
      expect(description).toMatch(/tenant_admin or project_manager/i);
      expect(description).toMatch(/403/);
    }
  });

  it("get_round_metrics documents its default metric basis", () => {
    const description = findTool("get_round_metrics").description;
    expect(description).toContain("k=5,10,20");
    expect(description).toContain("gain=exp");
    expect(description).toContain("weight=frequency");
    expect(description).toContain("relevance_threshold");
  });

  it("compare_rounds documents the fixed comparison basis", () => {
    const description = findTool("compare_rounds").description;
    expect(description).toMatch(/fixed/i);
    expect(description).toMatch(/gain=exp/);
    expect(description).toMatch(/weight=frequency/);
    expect(description).toMatch(/only k|k is adjustable|cannot be changed/i);
  });

  it("CSV tools say they return raw text", () => {
    for (const name of ["get_performance_csv", "export_labels_csv"]) {
      expect(findTool(name).description).toMatch(
        /raw CSV|CSV text|verbatim|not JSON/i,
      );
    }
  });

  it("export_labels_csv is open to any authenticated tenant user", () => {
    const description = findTool("export_labels_csv").description;
    expect(description).toMatch(/authenticated/i);
    expect(description).toMatch(/no project_manager|do not require/i);
  });
});
