import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ApiClient } from "./client.js";
import { toErrorResult, toToolResult } from "./result.js";
import { analysisTools } from "./tools/analysis.js";
import { operateDataTools } from "./tools/operate-data.js";
import { operateRoundsTools } from "./tools/operate-rounds.js";
import { participateTools } from "./tools/participate.js";
import type { ToolDef } from "./tools/types.js";

const SERVER_NAME = "queryjudge";
const SERVER_VERSION = "0.1.0";

/**
 * Server-level guidance sent to every MCP client during initialization.
 * It explains how the three tool groups relate, the participation
 * prerequisites, role requirements, and where analysis should start.
 */
export const INSTRUCTIONS = `QueryJudge exposes three groups of tools that share one REST API.

1. Participation (rater workflow): start_exam, next_exam_question, submit_exam_answer, next_task, submit_task, my_assignments, next_arbitration, submit_arbitration. This is how you do evaluation work. Qualification comes first: call start_exam and pass the admission exam before calling next_task; while unqualified, next_task returns { task: null, qualification: "required" }. Any grade below 2 must include a non-empty reason.

2. Operations (project data and rounds): list_projects, get_project, query sets, golden tasks, search sources, LLM configs, rounds, invalidations, resamples, and LLM calibrations. Use these to configure projects and drive evaluation rounds.

3. Analysis (read-only reporting): round metrics, round comparisons, query judgments, QC, performance CSV, judgment search, label exports, and audit logs. Start analysis from list_projects, then list_rounds for the chosen project, then get_round_metrics for a round; use the returned ids to drill into queries, judgments, and QC.

Roles determine which tools work. Every authenticated user can sit exams and, once qualified, rate tasks. Administrative, round-management, and analysis tools require the matching role. A 403 response means the current account lacks the required role: switch to an account that has it, or ask a project administrator for access.`;

/** All tools, in the public catalog order: participate → operateData → operateRounds → analysis. */
export const ALL_TOOLS: ToolDef[] = [
  ...participateTools,
  ...operateDataTools,
  ...operateRoundsTools,
  ...analysisTools,
];

/**
 * Builds an MCP server exposing every QueryJudge tool.
 *
 * Each tool delegates to the shared ApiClient and converts both success and
 * failure into CallToolResult values, so API errors surface as isError results
 * instead of tearing down the stdio connection.
 */
export function buildServer(client: ApiClient): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );

  for (const def of ALL_TOOLS) {
    server.registerTool(
      def.name,
      { description: def.description, inputSchema: def.schema },
      async (args): Promise<CallToolResult> => {
        // The result helpers use a minimal structural type; the SDK's result
        // shape only adds optional metadata/index-signature surface.
        try {
          return toToolResult(await def.handler(client, args)) as unknown as CallToolResult;
        } catch (error) {
          return toErrorResult(error) as unknown as CallToolResult;
        }
      },
    );
  }

  return server;
}
