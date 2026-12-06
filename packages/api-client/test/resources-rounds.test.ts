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

describe("round operations and analysis", () => {
  it("maps round operation, judgment, QC, audit, and calibration paths", async () => {
    const { client: c, fetchMock } = mockClient();

    await c.rounds.importResults("r1", { format: "jsonl", content: "{}" });
    await c.rounds.retryFetch("r1");
    await c.rounds.retryAnnotate("r1");
    await c.rounds.fallbackToHuman("r1");
    await c.rounds.invalidations("r1");
    await c.rounds.resolveInvalidations("r1", { pair_ids: ["x"], action: "rejudge" });
    await c.rounds.resample("r1");
    await c.judgments.byRoundQuery("r1", "q1");
    await c.qc.get("r1");
    await c.audit.list("p1", { action: "round.start", page: 2 });
    await c.llmCalibrations.list("p1");
    await c.llmCalibrations.get("p1", "run1");
    await c.llmCalibrations.retry("p1", "run1");
    await c.llmCalibrations.run("p1", "c1");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/rounds/r1/import-results",
      "https://qj.example/v1/rounds/r1/fetch/retry",
      "https://qj.example/v1/rounds/r1/annotate/retry",
      "https://qj.example/v1/rounds/r1/annotate/fallback",
      "https://qj.example/v1/rounds/r1/invalidations",
      "https://qj.example/v1/rounds/r1/invalidations/resolve",
      "https://qj.example/v1/rounds/r1/resample",
      "https://qj.example/v1/rounds/r1/queries/q1/judgments",
      "https://qj.example/v1/rounds/r1/qc",
      "https://qj.example/v1/projects/p1/audit-logs?action=round.start&page=2",
      "https://qj.example/v1/projects/p1/llm-calibrations",
      "https://qj.example/v1/projects/p1/llm-calibrations/run1",
      "https://qj.example/v1/projects/p1/llm-calibrations/run1/retry",
      "https://qj.example/v1/projects/p1/llm-configs/c1/calibrations",
    ]);
    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      "POST",
      "POST",
      "POST",
      "POST",
      "GET",
      "POST",
      "POST",
      "GET",
      "GET",
      "GET",
      "GET",
      "GET",
      "POST",
      "POST",
    ]);
  });

  it("passes round-operation bodies through verbatim", async () => {
    const { client, fetchMock } = mockClient();
    const importBody = { format: "csv", content: 'query_text,product_id\n"a",p1\n' };

    await client.rounds.importResults("r1", importBody);
    await client.rounds.resolveInvalidations("r1", {
      pair_ids: ["p1", "p2"],
      action: "reuse",
      reason: "duplicate",
    });

    const [importUrl, importInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(importUrl).toBe("https://qj.example/v1/rounds/r1/import-results");
    expect(importInit.body).toBe(JSON.stringify(importBody));

    const [resolveUrl, resolveInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(resolveUrl).toBe("https://qj.example/v1/rounds/r1/invalidations/resolve");
    expect(resolveInit.body).toBe(
      JSON.stringify({ pair_ids: ["p1", "p2"], action: "reuse", reason: "duplicate" }),
    );
  });

  it("lists project judgments with filters", async () => {
    const { client, fetchMock } = mockClient();

    await client.judgments.list("p1", { user_id: "u1", round_id: "r1", limit: 10, offset: 20 });

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://qj.example/v1/projects/p1/judgments?user_id=u1&round_id=r1&limit=10&offset=20",
    );
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
  });

  it("omits optional query strings", async () => {
    const { client, fetchMock } = mockClient();

    await client.judgments.list("p1");
    await client.audit.list("p1");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/projects/p1/judgments",
      "https://qj.example/v1/projects/p1/audit-logs",
    ]);
  });

  it("encodes ids in round-operation and calibration paths", async () => {
    const { client, fetchMock } = mockClient();

    await client.rounds.invalidations("r/1");
    await client.judgments.byRoundQuery("r/1", "q/1");
    await client.qc.get("r/1");
    await client.audit.list("p/1");
    await client.llmCalibrations.run("p/1", "c/1");
    await client.llmCalibrations.get("p/1", "run/1");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/rounds/r%2F1/invalidations",
      "https://qj.example/v1/rounds/r%2F1/queries/q%2F1/judgments",
      "https://qj.example/v1/rounds/r%2F1/qc",
      "https://qj.example/v1/projects/p%2F1/audit-logs",
      "https://qj.example/v1/projects/p%2F1/llm-configs/c%2F1/calibrations",
      "https://qj.example/v1/projects/p%2F1/llm-calibrations/run%2F1",
    ]);
  });
});
