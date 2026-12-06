import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../src/index";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rounds", () => {
  it("builds round, metrics, and compare URLs", async () => {
    const fetchMock = vi.fn().mockImplementation(() => jsonResponse({}));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.metrics("r1", { k: [5, 10], perQuery: true, relevanceThreshold: 2 });
    await client.rounds.compare("a", "b", { k: 10 });
    await client.rounds.start("r1");

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://qj.example/v1/rounds/r1/metrics?k=5%2C10&relevance_threshold=2&per_query=1",
    );
    expect(fetchMock.mock.calls[1][0]).toBe("https://qj.example/v1/rounds/a/compare/b?k=10");
    expect(fetchMock.mock.calls[2][1].method).toBe("POST");
    expect(fetchMock.mock.calls[2][0]).toBe("https://qj.example/v1/rounds/r1/start");
  });

  it("maps gain, weight, and perQuery=false without emitting extra params", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.metrics("r1", { gain: "linear", weight: "none", perQuery: false });

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://qj.example/v1/rounds/r1/metrics?gain=linear&weight=none",
    );
  });

  it("omits the metrics query string when options are omitted", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.metrics("r1");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/rounds/r1/metrics");
  });

  it("omits k when compare is called without options", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.compare("a", "b");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/rounds/a/compare/b");
  });

  it("lists rounds under a project with pagination", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ rounds: [] }));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.list("p1", { page: 2, page_size: 50 });

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://qj.example/v1/projects/p1/rounds?page=2&page_size=50",
    );
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
  });

  it("reads one round and its progress", async () => {
    const fetchMock = vi.fn().mockImplementation(() => jsonResponse({ id: "r1" }));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.get("r1");
    await client.rounds.progress("r1");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/rounds/r1");
    expect(fetchMock.mock.calls[1][0]).toBe("https://qj.example/v1/rounds/r1/progress");
  });

  it("creates a round with a JSON body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ round: { id: "r1" } }, 201));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.create("p1", { name: "Round A", top_n: 20 });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://qj.example/v1/projects/p1/rounds");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ name: "Round A", top_n: 20 }));
  });

  it("encodes ids used in round paths", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.rounds.get("r/1");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/rounds/r%2F1");
  });
});

describe("performance", () => {
  it("fetches the performance report with optional filters", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ raters: [] }));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.performance.get("p1", { from: "1", to: "2", round_id: "r1" });

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://qj.example/v1/projects/p1/performance?from=1&to=2&round_id=r1",
    );
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
  });

  it("omits the performance query string when no filters are given", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ raters: [] }));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    await client.performance.get("p1");

    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects/p1/performance");
  });
});
