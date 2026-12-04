import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ApiClient } from "../src/client.js";
import { operateDataTools } from "../src/tools/operate-data.js";
import type { ToolDef } from "../src/tools/types.js";

function findTool(name: string): ToolDef {
  const tool = operateDataTools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`missing tool: ${name}`);
  }
  return tool;
}

function mockClient(): {
  client: ApiClient;
  request: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn().mockResolvedValue({ ok: true });
  return { client: { request } as unknown as ApiClient, request };
}

const randomSpec = {
  method: "random",
  size: 100,
  seed: 42,
  filters: { category: "shoes", query_type: null },
};

const stratifiedSpec = {
  method: "stratified",
  seed: 7,
  strata: {
    mode: "auto_quantile",
    tiers: { head: 0.3, mid: 0.4, tail: 0.3 },
    quota: { head: 3, mid: 4, tail: 3 },
  },
};

// Special characters go through the handler untouched: the client alone
// JSON.stringify's the body (Review Focus #3, tool half).
const specialContent =
  'id,text\n1,"He said \\"hi\\" then\\nleft" 👍 中文,tab\tend\n';

interface RequestCase {
  name: string;
  args: Record<string, unknown>;
  method: string;
  path: string;
  query: Record<string, string | number | boolean> | undefined;
  body: unknown;
}

const requestCases: RequestCase[] = [
  {
    name: "list_projects",
    args: {},
    method: "GET",
    path: "/api/projects",
    query: undefined,
    body: undefined,
  },
  {
    name: "get_project",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1",
    query: undefined,
    body: undefined,
  },
  {
    name: "list_queries",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/queries",
    query: undefined,
    body: undefined,
  },
  {
    name: "list_queries",
    args: { project_id: "p1", limit: 5, offset: 10 },
    method: "GET",
    path: "/api/projects/p1/queries",
    query: { limit: 5, offset: 10 },
    body: undefined,
  },
  {
    name: "import_queries",
    args: { project_id: "p1", format: "csv", content: specialContent },
    method: "POST",
    path: "/api/projects/p1/queries/import",
    query: undefined,
    body: { format: "csv", content: specialContent },
  },
  {
    name: "list_query_sets",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/query-sets",
    query: undefined,
    body: undefined,
  },
  {
    name: "get_query_set",
    args: { project_id: "p1", set_id: "s1" },
    method: "GET",
    path: "/api/projects/p1/query-sets/s1",
    query: undefined,
    body: undefined,
  },
  {
    name: "get_query_set",
    args: { project_id: "p1", set_id: "s1", limit: 10, offset: 20 },
    method: "GET",
    path: "/api/projects/p1/query-sets/s1",
    query: { limit: 10, offset: 20 },
    body: undefined,
  },
  {
    name: "create_query_set",
    args: {
      project_id: "p1",
      name: "Set A",
      description: "head-heavy sample",
      spec: randomSpec,
    },
    method: "POST",
    path: "/api/projects/p1/query-sets",
    query: undefined,
    body: {
      name: "Set A",
      description: "head-heavy sample",
      spec: randomSpec,
    },
  },
  {
    name: "create_query_set",
    args: { project_id: "p1", name: "Stratified", spec: stratifiedSpec },
    method: "POST",
    path: "/api/projects/p1/query-sets",
    query: undefined,
    body: { name: "Stratified", spec: stratifiedSpec },
  },
  {
    name: "preview_query_set",
    args: { project_id: "p1", spec: randomSpec },
    method: "POST",
    path: "/api/projects/p1/query-sets/preview",
    query: undefined,
    body: { spec: randomSpec },
  },
  {
    name: "update_query_set",
    args: { project_id: "p1", set_id: "s1", name: "Renamed" },
    method: "PATCH",
    path: "/api/projects/p1/query-sets/s1",
    query: undefined,
    body: { name: "Renamed" },
  },
  {
    name: "update_query_set",
    args: { project_id: "p1", set_id: "s1", description: null },
    method: "PATCH",
    path: "/api/projects/p1/query-sets/s1",
    query: undefined,
    body: { description: null },
  },
  {
    name: "delete_query_set",
    args: { project_id: "p1", set_id: "s1" },
    method: "DELETE",
    path: "/api/projects/p1/query-sets/s1",
    query: undefined,
    body: undefined,
  },
  {
    name: "list_golden_tasks",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/golden-tasks",
    query: undefined,
    body: undefined,
  },
  {
    name: "create_golden_task",
    args: {
      project_id: "p1",
      query_id: "q1",
      product_id: "prod1",
      grade: 3,
      rationale: "exact match",
    },
    method: "POST",
    path: "/api/projects/p1/golden-tasks",
    query: undefined,
    body: {
      query_id: "q1",
      product_id: "prod1",
      grade: 3,
      rationale: "exact match",
    },
  },
  {
    name: "create_golden_task",
    args: { project_id: "p1", from_pair_id: "pair1", rationale: "agreed" },
    method: "POST",
    path: "/api/projects/p1/golden-tasks",
    query: undefined,
    body: { from_pair_id: "pair1", rationale: "agreed" },
  },
  {
    name: "update_golden_task",
    args: { project_id: "p1", task_id: "t1", active: false },
    method: "PATCH",
    path: "/api/projects/p1/golden-tasks/t1",
    query: undefined,
    body: { active: false },
  },
  {
    name: "update_golden_task",
    args: {
      project_id: "p1",
      task_id: "t1",
      rationale: "needs a clearer rationale",
    },
    method: "PATCH",
    path: "/api/projects/p1/golden-tasks/t1",
    query: undefined,
    body: { rationale: "needs a clearer rationale" },
  },
  {
    name: "list_search_sources",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/search-sources",
    query: undefined,
    body: undefined,
  },
  {
    name: "test_search_source",
    args: { project_id: "p1", source_id: "s1", query_text: "red shoes" },
    method: "POST",
    path: "/api/projects/p1/search-sources/s1/test",
    query: undefined,
    body: { query_text: "red shoes" },
  },
  {
    name: "list_search_source_templates",
    args: {},
    method: "GET",
    path: "/api/search-source-templates",
    query: undefined,
    body: undefined,
  },
  {
    name: "list_llm_configs",
    args: { project_id: "p1" },
    method: "GET",
    path: "/api/projects/p1/llm-configs",
    query: undefined,
    body: undefined,
  },
  {
    name: "test_llm_config",
    args: {
      project_id: "p1",
      config_id: "c1",
      query_text: "red shoes",
      product: {
        title: "Red Running Shoes",
        category: "shoes",
        price: "79.99",
        attrs: { color: "red" },
      },
    },
    method: "POST",
    path: "/api/projects/p1/llm-configs/c1/test",
    query: undefined,
    body: {
      query_text: "red shoes",
      product: {
        title: "Red Running Shoes",
        category: "shoes",
        price: "79.99",
        attrs: { color: "red" },
      },
    },
  },
  {
    name: "test_llm_config",
    args: {
      project_id: "p1",
      config_id: "c1",
      query_text: "red shoes",
      product: { title: "Red Running Shoes" },
    },
    method: "POST",
    path: "/api/projects/p1/llm-configs/c1/test",
    query: undefined,
    body: {
      query_text: "red shoes",
      product: { title: "Red Running Shoes" },
    },
  },
];

describe("operateDataTools request construction", () => {
  it.each(requestCases)(
    "$name calls $method $path",
    async ({ name, args, method, path, query, body }) => {
      const { client, request } = mockClient();

      const result = await findTool(name).handler(client, args);

      expect(request).toHaveBeenCalledWith(method, path, { query, body });
      expect(result).toEqual({ ok: true });
    },
  );

  it("import_queries passes special-character content through unchanged", async () => {
    const { client, request } = mockClient();

    await findTool("import_queries").handler(client, {
      project_id: "p1",
      format: "jsonl",
      content: specialContent,
    });

    const body = request.mock.calls[0][2].body as {
      format: string;
      content: string;
    };
    expect(body.content).toBe(specialContent);
    expect(body.content).toContain('\\"hi\\"');
    expect(body.content).toContain("👍");
    expect(body.content).toContain("\t");
  });

  it("encodes path ids before joining them", async () => {
    const { client, request } = mockClient();

    await findTool("get_project").handler(client, { project_id: "p/1?#" });

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/api/projects/p%2F1%3F%23",
      { query: undefined, body: undefined },
    );
  });

  it("exports exactly the eighteen data/config operate tools", () => {
    expect(operateDataTools.map((tool) => tool.name)).toEqual([
      "list_projects",
      "get_project",
      "list_queries",
      "import_queries",
      "list_query_sets",
      "get_query_set",
      "create_query_set",
      "preview_query_set",
      "update_query_set",
      "delete_query_set",
      "list_golden_tasks",
      "create_golden_task",
      "update_golden_task",
      "list_search_sources",
      "test_search_source",
      "list_search_source_templates",
      "list_llm_configs",
      "test_llm_config",
    ]);
  });
});

describe("operateDataTools schemas", () => {
  const rejected: Array<{
    name: string;
    args: Record<string, unknown>;
    key: string;
  }> = [
    { name: "get_project", args: {}, key: "project_id" },
    { name: "list_queries", args: { project_id: "p1", limit: 0 }, key: "limit" },
    {
      name: "import_queries",
      args: { project_id: "p1", format: "csv" },
      key: "content",
    },
    { name: "list_query_sets", args: {}, key: "project_id" },
    { name: "get_query_set", args: { project_id: "p1" }, key: "set_id" },
    { name: "create_query_set", args: { project_id: "p1" }, key: "name" },
    { name: "preview_query_set", args: { project_id: "p1" }, key: "spec" },
    {
      name: "update_query_set",
      args: { project_id: "p1", set_id: "s1", name: 3 },
      key: "name",
    },
    { name: "delete_query_set", args: { set_id: "s1" }, key: "project_id" },
    { name: "list_golden_tasks", args: {}, key: "project_id" },
    {
      name: "create_golden_task",
      args: { project_id: "p1", from_pair_id: "pair1" },
      key: "rationale",
    },
    {
      name: "update_golden_task",
      args: { project_id: "p1", task_id: "t1", rationale: "" },
      key: "rationale",
    },
    { name: "list_search_sources", args: {}, key: "project_id" },
    {
      name: "test_search_source",
      args: { project_id: "p1", source_id: "s1", query_text: "   " },
      key: "query_text",
    },
    { name: "list_llm_configs", args: {}, key: "project_id" },
    {
      name: "test_llm_config",
      args: { project_id: "p1", config_id: "c1", query_text: "q" },
      key: "product",
    },
    {
      name: "test_llm_config",
      args: {
        project_id: "p1",
        config_id: "c1",
        query_text: "q",
        product: {},
      },
      key: "product",
    },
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

  it("parameterless tools accept an empty argument object", () => {
    for (const name of ["list_projects", "list_search_source_templates"]) {
      expect(z.object(findTool(name).schema).safeParse({}).success).toBe(true);
    }
  });

  it("import_queries requires csv/jsonl format and accepts empty content", () => {
    const schema = z.object(findTool("import_queries").schema);
    expect(
      schema.safeParse({ project_id: "p1", format: "xlsx", content: "" })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({ project_id: "p1", format: "jsonl", content: "" })
        .success,
    ).toBe(true);
  });

  it("list_queries coerces and bounds limit/offset like the worker", () => {
    const schema = z.object(findTool("list_queries").schema);
    expect(
      schema.safeParse({ project_id: "p1", limit: "10", offset: "0" }).success,
    ).toBe(true);
    expect(schema.safeParse({ project_id: "p1", offset: -1 }).success).toBe(
      false,
    );
    expect(schema.safeParse({ project_id: "p1", limit: "abc" }).success).toBe(
      false,
    );
  });

  it("get_query_set validates and coerces the detail page query", () => {
    const schema = z.object(findTool("get_query_set").schema);
    expect(
      schema.safeParse({ project_id: "p1", set_id: "s1", limit: "25" }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ project_id: "p1", set_id: "s1", offset: -5 }).success,
    ).toBe(false);
  });

  it("create_query_set accepts every sampling method and rejects bad specs", () => {
    const schema = z.object(findTool("create_query_set").schema);
    expect(
      schema.safeParse({ project_id: "p1", name: "A", spec: randomSpec }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "B",
        spec: { method: "pps", size: 10, seed: 0 },
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ project_id: "p1", name: "C", spec: stratifiedSpec })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "D",
        spec: {
          method: "stratified",
          seed: 1,
          strata: {
            mode: "manual",
            boundaries: [{ key: "head", min_freq: 5 }],
            quota: { head: 1 },
          },
        },
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "E",
        spec: { method: "unknown", size: 1, seed: 1 },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "F",
        spec: { method: "random", size: 0, seed: 1 },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "G",
        spec: {
          ...stratifiedSpec,
          strata: {
            ...stratifiedSpec.strata,
            tiers: { head: 0.5, mid: 0.4, tail: 0.3 },
          },
        },
      }).success,
    ).toBe(false);
  });

  it("preview_query_set requires a valid spec", () => {
    const schema = z.object(findTool("preview_query_set").schema);
    expect(schema.safeParse({ project_id: "p1", spec: randomSpec }).success).toBe(
      true,
    );
    expect(
      schema.safeParse({ project_id: "p1", spec: { method: "random" } }).success,
    ).toBe(false);
  });

  it("update_query_set allows a null description but not empty names", () => {
    const schema = z.object(findTool("update_query_set").schema);
    expect(
      schema.safeParse({ project_id: "p1", set_id: "s1", description: null })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ project_id: "p1", set_id: "s1", name: "" }).success,
    ).toBe(false);
  });

  it("create_golden_task accepts both variants and integer grades only", () => {
    const schema = z.object(findTool("create_golden_task").schema);
    expect(
      schema.safeParse({
        project_id: "p1",
        query_id: "q1",
        product_id: "prod1",
        grade: 2,
        rationale: "ok",
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        from_pair_id: "pair1",
        rationale: "ok",
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        query_id: "q1",
        product_id: "prod1",
        grade: 2.5,
        rationale: "ok",
      }).success,
    ).toBe(false);
  });

  it("update_golden_task accepts active/rationale and rejects blank rationale", () => {
    const schema = z.object(findTool("update_golden_task").schema);
    expect(
      schema.safeParse({ project_id: "p1", task_id: "t1", active: true }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ project_id: "p1", task_id: "t1", active: "yes" })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({ project_id: "p1", task_id: "t1", rationale: "   " })
        .success,
    ).toBe(false);
  });

  it("test_search_source bounds query_text to the worker limits", () => {
    const schema = z.object(findTool("test_search_source").schema);
    expect(
      schema.safeParse({ project_id: "p1", source_id: "s1", query_text: "ok" })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        source_id: "s1",
        query_text: "x".repeat(1001),
      }).success,
    ).toBe(false);
  });

  it("test_llm_config validates the nested product shape", () => {
    const schema = z.object(findTool("test_llm_config").schema);
    const base = { project_id: "p1", config_id: "c1", query_text: "q" };
    expect(
      schema.safeParse({ ...base, product: { title: "T" } }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...base,
        product: { title: "" },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...base,
        product: { title: "T", extra: true },
      }).success,
    ).toBe(false);
  });
});

describe("operateDataTools descriptions", () => {
  it("every description states the endpoint's role requirement", () => {
    for (const tool of operateDataTools) {
      expect(tool.description).toMatch(
        /tenant_admin|project_manager|authenticated/i,
      );
    }
  });

  it("create_golden_task documents from_pair_id and the finalized-pair rule", () => {
    const description = findTool("create_golden_task").description;
    expect(description).toContain("from_pair_id");
    expect(description).toMatch(/finalized/i);
    expect(description).toContain("rationale");
  });

  it("test_search_source documents that both outcomes are HTTP 200", () => {
    const description = findTool("test_search_source").description;
    expect(description).toMatch(/HTTP 200/);
    expect(description).toContain("ok");
    expect(description).toMatch(/query_text/);
  });

  it("test_llm_config documents that both outcomes are HTTP 200", () => {
    const description = findTool("test_llm_config").description;
    expect(description).toMatch(/HTTP 200/);
    expect(description).toContain("ok");
    expect(description).toMatch(/product/);
  });

  it("login-only reads are explicitly marked as not requiring a manager role", () => {
    for (const name of [
      "list_projects",
      "get_project",
      "list_queries",
      "list_search_source_templates",
      "list_llm_configs",
    ]) {
      const description = findTool(name).description;
      expect(description).toMatch(/authenticated/i);
      expect(description).toMatch(/no project_manager|do not require/i);
    }
  });

  it("write tools name the manager roles", () => {
    for (const tool of operateDataTools) {
      if (tool.name.startsWith("list_") || tool.name.startsWith("get_")) {
        continue;
      }
      expect(tool.description).toMatch(/tenant_admin or project_manager/i);
    }
  });
});
