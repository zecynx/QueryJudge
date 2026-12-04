import type { ZodRawShape } from "zod";
import type { ApiClient } from "../client.js";

/** One MCP tool backed by exactly one QueryJudge worker endpoint. */
export interface ToolDef {
  name: string;
  /** English, agent-facing; states role requirements and prerequisites. */
  description: string;
  /** zod v3 raw shape, as expected by McpServer.registerTool. */
  schema: ZodRawShape;
  handler: (client: ApiClient, args: Record<string, unknown>) => Promise<unknown>;
}
