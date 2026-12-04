#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ApiClient } from "./client.js";
import { loadConfig, type McpConfig } from "./config.js";
import { buildServer } from "./server.js";

/** Reads config or exits with the copy-paste guidance printed to stderr. */
function readConfig(): McpConfig {
  try {
    return loadConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const config = readConfig();
const server = buildServer(new ApiClient(config));
await server.connect(new StdioServerTransport());
