import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createClient } from "@queryjudge/api-client";
import { loadConfig } from "../src/config.js";
import { ALL_TOOLS, buildServer } from "../src/server.js";
import { analysisTools } from "../src/tools/analysis.js";
import { operateDataTools } from "../src/tools/operate-data.js";
import { operateRoundsTools } from "../src/tools/operate-rounds.js";
import { participateTools } from "../src/tools/participate.js";

const baseConfig = {
  baseUrl: "https://queryjudge.example.com",
  token: "tok_test_123",
  timeoutMs: 10_000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function connect(client: ReturnType<typeof createClient>): Promise<{
  sdk: Client;
  close: () => Promise<void>;
}> {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const server = buildServer(client);
  await server.connect(serverTransport);

  const sdk = new Client({ name: "test-client", version: "1.0.0" });
  await sdk.connect(clientTransport);

  return {
    sdk,
    close: async () => {
      await sdk.close();
      await server.close();
    },
  };
}

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const [content] = result.content as Array<{ type: string; text?: string }>;
  return content?.text ?? "";
}

describe("buildServer", () => {
  it("lists all 51 tools in participate → operateData → operateRounds → analysis order", async () => {
    const { sdk, close } = await connect(createClient(baseConfig));
    try {
      const expectedNames = [
        ...participateTools,
        ...operateDataTools,
        ...operateRoundsTools,
        ...analysisTools,
      ].map((tool) => tool.name);

      const { tools } = await sdk.listTools();

      expect(tools).toHaveLength(51);
      expect(ALL_TOOLS.map((tool) => tool.name)).toEqual(expectedNames);
      expect(tools.map((tool) => tool.name)).toEqual(expectedNames);
      for (const tool of tools) {
        expect(typeof tool.description).toBe("string");
        expect(tool.description?.trim().length).toBeGreaterThan(0);
      }
    } finally {
      await close();
    }
  });

  it("calls next_task end-to-end and returns the worker JSON as text", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ task: null }));
    vi.stubGlobal("fetch", fetchMock);

    const { sdk, close } = await connect(createClient(baseConfig));
    try {
      const result = await sdk.callTool({
        name: "next_task",
        arguments: { project_id: "p1" },
      });

      expect(result.isError).not.toBe(true);
      expect(JSON.parse(firstText(result))).toEqual({ task: null });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await close();
    }
  });

  it("maps an ApiError to an isError result without breaking the connection", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: "forbidden" }, 403));
    vi.stubGlobal("fetch", fetchMock);

    const { sdk, close } = await connect(createClient(baseConfig));
    try {
      const result = await sdk.callTool({
        name: "next_task",
        arguments: { project_id: "p1" },
      });

      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain("forbidden");

      const { tools } = await sdk.listTools();
      expect(tools).toHaveLength(51);
    } finally {
      await close();
    }
  });
});

describe("loadConfig", () => {
  it("throws an error naming QUERYJUDGE_BASE_URL with a copy-paste config example", () => {
    let message = "";
    try {
      loadConfig({});
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("QUERYJUDGE_BASE_URL");
    expect(message).toContain("QUERYJUDGE_API_TOKEN");
    expect(message).toContain("mcpServers");
    expect(message).toContain("<your-token>");
  });
});
