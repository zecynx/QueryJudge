import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../src/index";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockClient() {
  const fetchMock = vi.fn().mockImplementation(() => jsonResponse({}));
  const client = createClient({
    baseUrl: "https://qj.example",
    token: "t",
    fetch: fetchMock,
  });
  return { client, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("data resources", () => {
  it("maps data-resource paths", async () => {
    const { client: c, fetchMock } = mockClient();

    await c.projects.list({ page: 2 });
    await c.queries.list("p1", { limit: 50 });
    await c.querySets.preview("p1", { query_ids: ["q1"] });
    await c.goldenTasks.update("p1", "t1", { active: false });
    await c.searchSources.test("p1", "s1", { query_text: "red shoes" });
    await c.llmConfigs.list("p1");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects?page=2");
    expect(fetchMock.mock.calls[1][0]).toBe("https://qj.example/v1/projects/p1/queries?limit=50");
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://qj.example/v1/projects/p1/query-sets/preview",
    );
    expect(fetchMock.mock.calls[3][0]).toBe("https://qj.example/v1/projects/p1/golden-tasks/t1");
    expect(fetchMock.mock.calls[4][0]).toBe(
      "https://qj.example/v1/projects/p1/search-sources/s1/test",
    );
    expect(fetchMock.mock.calls[5][0]).toBe("https://qj.example/v1/projects/p1/llm-configs");

    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      "GET",
      "GET",
      "POST",
      "PATCH",
      "POST",
      "GET",
    ]);
  });

  it("maps project endpoints", async () => {
    const { client, fetchMock } = mockClient();

    await client.projects.list();
    await client.projects.get("p1");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects");
    expect(fetchMock.mock.calls[1][0]).toBe("https://qj.example/v1/projects/p1");
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    expect(fetchMock.mock.calls[1][1].method).toBe("GET");
  });

  it("maps query endpoints and passes the import body through verbatim", async () => {
    const { client, fetchMock } = mockClient();
    const content = 'id,text\n1,"hi" 👍\n';

    await client.queries.list("p1");
    await client.queries.import("p1", { format: "csv", content });

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects/p1/queries");
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");

    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("https://qj.example/v1/projects/p1/queries/import");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ format: "csv", content }));
  });

  it("maps every query-set endpoint", async () => {
    const { client, fetchMock } = mockClient();
    const body = { name: "Set A", spec: { method: "random", size: 10, seed: 1 } };

    await client.querySets.list("p1");
    await client.querySets.get("p1", "s1", { limit: 10, offset: 20 });
    await client.querySets.create("p1", body);
    await client.querySets.preview("p1", { spec: body.spec });
    await client.querySets.update("p1", "s1", { name: "Renamed" });
    await client.querySets.delete("p1", "s1");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/projects/p1/query-sets",
      "https://qj.example/v1/projects/p1/query-sets/s1?limit=10&offset=20",
      "https://qj.example/v1/projects/p1/query-sets",
      "https://qj.example/v1/projects/p1/query-sets/preview",
      "https://qj.example/v1/projects/p1/query-sets/s1",
      "https://qj.example/v1/projects/p1/query-sets/s1",
    ]);
    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      "GET",
      "GET",
      "POST",
      "POST",
      "PATCH",
      "DELETE",
    ]);
    expect(fetchMock.mock.calls[2][1].body).toBe(JSON.stringify(body));
    expect(fetchMock.mock.calls[4][1].body).toBe(JSON.stringify({ name: "Renamed" }));
  });

  it("maps every golden-task endpoint", async () => {
    const { client, fetchMock } = mockClient();

    await client.goldenTasks.list("p1");
    await client.goldenTasks.create("p1", { query_id: "q1", product_id: "x", grade: 3, rationale: "r" });
    await client.goldenTasks.update("p1", "t1", { active: false });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/projects/p1/golden-tasks",
      "https://qj.example/v1/projects/p1/golden-tasks",
      "https://qj.example/v1/projects/p1/golden-tasks/t1",
    ]);
    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      "GET",
      "POST",
      "PATCH",
    ]);
    expect(fetchMock.mock.calls[2][1].body).toBe(JSON.stringify({ active: false }));
  });

  it("maps every search-source endpoint", async () => {
    const { client, fetchMock } = mockClient();

    await client.searchSources.list("p1");
    await client.searchSources.test("p1", "s1", { query_text: "red shoes" });
    await client.searchSources.templates({ page: 2 });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/projects/p1/search-sources",
      "https://qj.example/v1/projects/p1/search-sources/s1/test",
      "https://qj.example/v1/search-source-templates?page=2",
    ]);
    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      "GET",
      "POST",
      "GET",
    ]);
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({ query_text: "red shoes" }));
  });

  it("maps every LLM-config endpoint", async () => {
    const { client, fetchMock } = mockClient();
    const body = { query_text: "red shoes", product: { title: "Red Shoes" } };

    await client.llmConfigs.list("p1");
    await client.llmConfigs.test("p1", "c1", body);

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects/p1/llm-configs");
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://qj.example/v1/projects/p1/llm-configs/c1/test",
    );
    expect(fetchMock.mock.calls[1][1].method).toBe("POST");
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify(body));
  });

  it("encodes path ids in every resource", async () => {
    const { client, fetchMock } = mockClient();

    await client.projects.get("p/1");
    await client.queries.list("p/1");
    await client.querySets.get("p/1", "s/1");
    await client.goldenTasks.update("p/1", "t/1", {});
    await client.searchSources.test("p/1", "s/1", {});
    await client.llmConfigs.test("p/1", "c/1", {});

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/projects/p%2F1",
      "https://qj.example/v1/projects/p%2F1/queries",
      "https://qj.example/v1/projects/p%2F1/query-sets/s%2F1",
      "https://qj.example/v1/projects/p%2F1/golden-tasks/t%2F1",
      "https://qj.example/v1/projects/p%2F1/search-sources/s%2F1/test",
      "https://qj.example/v1/projects/p%2F1/llm-configs/c%2F1/test",
    ]);
  });

  it("omits query strings and bodies when callers pass none", async () => {
    const { client, fetchMock } = mockClient();

    await client.querySets.get("p1", "s1");
    await client.querySets.delete("p1", "s1");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects/p1/query-sets/s1");
    const deleteInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(deleteInit.body).toBeUndefined();
    expect(fetchMock.mock.calls[1][0]).toBe("https://qj.example/v1/projects/p1/query-sets/s1");
  });
});
