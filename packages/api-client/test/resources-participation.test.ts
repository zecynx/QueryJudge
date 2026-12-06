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

describe("participation", () => {
  it("maps exam, task, and arbitration paths", async () => {
    const { client: c, fetchMock } = mockClient();

    await c.exam.start("p1");
    await c.exam.next("p1");
    await c.exam.submit("a1", { grade: 3, reason: "clear match" });
    await c.tasks.next("p1");
    await c.tasks.submit("a2", { grade: 2 });
    await c.tasks.myAssignments("p1", { limit: 20, offset: 0, status: "assigned" });
    await c.arbitration.next("p1");
    await c.arbitration.submit("pair1", { grade: 3, reason: "tie-break" });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/projects/p1/exam/start",
      "https://qj.example/v1/projects/p1/exam/next",
      "https://qj.example/v1/exam/a1/submit",
      "https://qj.example/v1/projects/p1/tasks/next",
      "https://qj.example/v1/tasks/a2/submit",
      "https://qj.example/v1/projects/p1/my/assignments?limit=20&offset=0&status=assigned",
      "https://qj.example/v1/projects/p1/arbitration/next",
      "https://qj.example/v1/arbitration/pair1/submit",
    ]);
    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      "POST",
      "GET",
      "POST",
      "GET",
      "POST",
      "GET",
      "GET",
      "POST",
    ]);
  });

  it("passes submission bodies through verbatim", async () => {
    const { client, fetchMock } = mockClient();
    const body = { grade: 4, reason: "exact" };

    await client.exam.submit("a1", body);
    await client.tasks.submit("a2", body);
    await client.arbitration.submit("pair1", body);

    for (const index of [0, 1, 2]) {
      expect(fetchMock.mock.calls[index][1].body).toBe(JSON.stringify(body));
    }
  });

  it("omits the query string when my assignments has no filters", async () => {
    const { client, fetchMock } = mockClient();

    await client.tasks.myAssignments("p1");

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://qj.example/v1/projects/p1/my/assignments",
    );
  });

  it("encodes ids in participation paths", async () => {
    const { client, fetchMock } = mockClient();

    await client.exam.start("p/1");
    await client.exam.submit("a/1", { grade: 1, reason: "no" });
    await client.tasks.submit("a/1", { grade: 1, reason: "no" });
    await client.tasks.myAssignments("p/1");
    await client.arbitration.next("p/1");
    await client.arbitration.submit("pair/1", { grade: 3, reason: "ok" });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://qj.example/v1/projects/p%2F1/exam/start",
      "https://qj.example/v1/exam/a%2F1/submit",
      "https://qj.example/v1/tasks/a%2F1/submit",
      "https://qj.example/v1/projects/p%2F1/my/assignments",
      "https://qj.example/v1/projects/p%2F1/arbitration/next",
      "https://qj.example/v1/arbitration/pair%2F1/submit",
    ]);
  });
});
