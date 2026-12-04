import { z } from "zod";
import type { ApiClient } from "../client.js";
import type { ToolDef } from "./types.js";

type QueryValue = string | number | boolean | undefined;

/** Path parameters arrive snake_cased and untrusted; encode before joining. */
function pathId(args: Record<string, unknown>, key: string): string {
  return encodeURIComponent(String(args[key]));
}

/** Copies only the supplied query fields, so the worker still applies its
 * own defaults when the caller omits them. */
function pickQuery(
  args: Record<string, unknown>,
  keys: readonly string[],
): Record<string, QueryValue> | undefined {
  const query: Record<string, QueryValue> = {};
  let hasValue = false;
  for (const key of keys) {
    const value = args[key];
    if (value !== undefined) {
      query[key] = value as QueryValue;
      hasValue = true;
    }
  }
  return hasValue ? query : undefined;
}

/** Same-name body pass-through; undefined optional fields stay omitted. */
function pickBody(
  args: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of keys) {
    if (args[key] !== undefined) {
      body[key] = args[key];
    }
  }
  return body;
}

const projectId = z.string().min(1).describe("Project id.");
const assignmentId = z.string().min(1).describe("Assignment id.");
const pairId = z.string().min(1).describe("Arbitration pair id.");
const grade = z
  .number()
  .int()
  .min(0)
  .describe("Integer grade within the project's grading levels.");

export const participateTools: ToolDef[] = [
  {
    name: "start_exam",
    description:
      "Start or resume the rater qualification exam for a project. Any authenticated user may sit the exam; no rater role is required beforehand. Idempotent: when you already have an unanswered exam batch, the existing batch is returned instead of drawing a new one. Returns { exam: { total } }; a project without active golden tasks fails with golden_pool_empty.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request("POST", `/api/projects/${pathId(args, "project_id")}/exam/start`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "next_exam_question",
    description:
      "Fetch the next unanswered question of your current qualification-exam batch in a project. Returns { question: { assignment_id, query, product } }, or { question: null, result: { score, passed, total, correct } } once the last answer has been scored; with no exam it returns { question: null, result: null }. Per-question correctness is never revealed — read the scored result here after answering.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request("GET", `/api/projects/${pathId(args, "project_id")}/exam/next`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "submit_exam_answer",
    description:
      "Submit an answer for one assignment in your qualification exam. Required: the exam assignment_id and an integer grade. reason is optional for exam answers. Returns { result: \"recorded\" } and never reveals whether the answer was correct; a duplicate submission fails with already_submitted.",
    schema: {
      assignment_id: assignmentId,
      grade,
      reason: z.string().optional().describe("Optional exam-answer reason."),
    },
    handler: (client: ApiClient, args) =>
      client.request("POST", `/api/exam/${pathId(args, "assignment_id")}/submit`, {
        query: undefined,
        body: pickBody(args, ["grade", "reason"]),
      }),
  },
  {
    name: "next_task",
    description:
      "Claim the next evaluation task in a project. Requires a rater role and a passed admission exam. Returns { task: {...} }, or { task: null, qualification: \"required\" | \"suspended\" }: when qualification is \"required\", call start_exam to take the admission exam; when it is \"suspended\", the circuit breaker has blocked you and you cannot continue rating. { task: null } without a qualification means no task is currently available.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request("GET", `/api/projects/${pathId(args, "project_id")}/tasks/next`, {
        query: undefined,
        body: undefined,
      }),
  },
  {
    name: "submit_task",
    description:
      "Submit a judgment for one task assignment. Required: assignment_id and an integer grade within the project's grading levels. A grade < 2 must include a non-empty reason. Returns { result: \"recorded\" | \"agreed\" | \"to_arbitration\" }; a duplicate submission fails with already_submitted.",
    schema: {
      assignment_id: assignmentId,
      grade,
      reason: z
        .string()
        .optional()
        .describe("Required when grade < 2; optional otherwise."),
    },
    handler: (client: ApiClient, args) =>
      client.request("POST", `/api/tasks/${pathId(args, "assignment_id")}/submit`, {
        query: undefined,
        body: pickBody(args, ["grade", "reason"]),
      }),
  },
  {
    name: "my_assignments",
    description:
      "List your own assignments in a project, newest first. Optional query: limit (1-100, default 20), offset (>= 0, default 0), status (assigned | submitted | expired). Returns { assignments, total }.",
    schema: {
      project_id: projectId,
      limit: z.coerce.number().int().min(1).max(100).default(20),
      offset: z.coerce.number().int().min(0).default(0),
      status: z.enum(["assigned", "submitted", "expired"]).optional(),
    },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/my/assignments`,
        {
          query: pickQuery(args, ["limit", "offset", "status"]),
          body: undefined,
        },
      ),
  },
  {
    name: "next_arbitration",
    description:
      "Fetch the next blind arbitration case in a project. Requires an arbitrator, tenant_admin, or project_manager role, and you must not be a participant in the case. Returns { case: { pair_id, query, product, judgments: [{ label, grade, reason }], grading } } or { case: null } when no eligible case exists.",
    schema: { project_id: projectId },
    handler: (client: ApiClient, args) =>
      client.request(
        "GET",
        `/api/projects/${pathId(args, "project_id")}/arbitration/next`,
        { query: undefined, body: undefined },
      ),
  },
  {
    name: "submit_arbitration",
    description:
      "Submit a ruling for an arbitration case. Requires an arbitrator, tenant_admin, or project_manager role, and you must not have judged the case. Required: pair_id, an integer grade within the project's grading levels, and a non-empty reason (always required). Returns { result: \"arbitrated\" }.",
    schema: {
      pair_id: pairId,
      grade,
      reason: z.string().min(1).describe("Always required for an arbitration ruling."),
    },
    handler: (client: ApiClient, args) =>
      client.request("POST", `/api/arbitration/${pathId(args, "pair_id")}/submit`, {
        query: undefined,
        body: pickBody(args, ["grade", "reason"]),
      }),
  },
];
