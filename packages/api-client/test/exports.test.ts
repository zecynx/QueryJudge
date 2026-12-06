import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient, type RequestOptions } from "../src/index";
import { createExportsResource } from "../src/resources/exports";

function bytesResponse(bytes: Uint8Array): Response {
  return new Response(bytes, {
    status: 200,
    headers: { "content-type": "application/octet-stream" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("exports", () => {
  it("passes export bytes through unchanged", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
    const fetchMock = vi.fn().mockResolvedValue(bytesResponse(bytes));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    expect(await client.exports.labelsCsv("p1")).toEqual(bytes);
    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects/p1/labels.csv");
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
  });

  it("fetches the performance CSV with optional filters", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x52]);
    const fetchMock = vi.fn().mockResolvedValue(bytesResponse(bytes));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    const result = await client.exports.performanceCsv("p1", { from: "1", to: "2", round_id: "r1" });

    expect(result).toEqual(bytes);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://qj.example/v1/projects/p1/performance.csv?from=1&to=2&round_id=r1",
    );
  });

  it("fetches the project archive as bytes", async () => {
    const bytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
    const fetchMock = vi.fn().mockResolvedValue(bytesResponse(bytes));
    const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });

    const result = await client.exports.projectArchive("p1");

    expect(result).toEqual(bytes);
    expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects/p1/export");
  });

  it("gives every export a 300s timeout override", async () => {
    const calls: Array<{ method: string; path: string; opts?: RequestOptions }> = [];
    const requestBytes = async (
      method: string,
      path: string,
      opts?: RequestOptions,
    ): Promise<Uint8Array> => {
      calls.push({ method, path, opts });
      return new Uint8Array();
    };
    const exports = createExportsResource(requestBytes);

    await exports.labelsCsv("p1");
    await exports.performanceCsv("p1", { round_id: "r1" });
    await exports.projectArchive("p1");

    expect(calls.map((call) => call.opts?.timeoutMs)).toEqual([300_000, 300_000, 300_000]);
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);
    expect(calls.map((call) => call.path)).toEqual([
      "/projects/p1/labels.csv",
      "/projects/p1/performance.csv",
      "/projects/p1/export",
    ]);
    expect(calls[1].opts?.query).toEqual({ round_id: "r1" });
  });
});
