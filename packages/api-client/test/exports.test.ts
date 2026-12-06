import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../src/index";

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

  it("gives exports a long timeout override instead of the client default", async () => {
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 20);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        });
      });
      return bytesResponse(new Uint8Array([1, 2, 3]));
    });
    const client = createClient({
      baseUrl: "https://qj.example",
      token: "t",
      timeoutMs: 1,
      fetch: fetchMock,
    });

    await expect(client.exports.labelsCsv("p1")).resolves.toEqual(new Uint8Array([1, 2, 3]));
  });
});
