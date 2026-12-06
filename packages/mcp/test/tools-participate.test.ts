import { describe, expect, it } from "vitest";
import { z } from "zod";
import { participateTools } from "../src/tools/participate.js";
import type { ToolDef } from "../src/tools/types.js";
import { fakeClient, totalCalls, type ResourceCase } from "./fake-client.js";

function findTool(name: string): ToolDef {
  const tool = participateTools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`missing tool: ${name}`);
  }
  return tool;
}

const shape = {
  exam: ["start", "next", "submit"],
  tasks: ["next", "submit", "myAssignments"],
  arbitration: ["next", "submit"],
} as const;

const requestCases: ResourceCase[] = [
  {
    name: "start_exam",
    args: { project_id: "p1" },
    resource: "exam",
    method: "start",
    params: ["p1"],
  },
  {
    name: "next_exam_question",
    args: { project_id: "p1" },
    resource: "exam",
    method: "next",
    params: ["p1"],
  },
  {
    name: "submit_exam_answer",
    args: { assignment_id: "a1", grade: 3 },
    resource: "exam",
    method: "submit",
    params: ["a1", { grade: 3 }],
  },
  {
    name: "submit_exam_answer",
    args: { assignment_id: "a1", grade: 1, reason: "off-topic" },
    resource: "exam",
    method: "submit",
    params: ["a1", { grade: 1, reason: "off-topic" }],
  },
  {
    name: "next_task",
    args: { project_id: "p1" },
    resource: "tasks",
    method: "next",
    params: ["p1"],
  },
  {
    name: "submit_task",
    args: { assignment_id: "a2", grade: 1, reason: "wrong product" },
    resource: "tasks",
    method: "submit",
    params: ["a2", { grade: 1, reason: "wrong product" }],
  },
  {
    name: "submit_task",
    args: { assignment_id: "a2", grade: 3 },
    resource: "tasks",
    method: "submit",
    params: ["a2", { grade: 3 }],
  },
  {
    name: "my_assignments",
    args: { project_id: "p1" },
    resource: "tasks",
    method: "myAssignments",
    params: ["p1", undefined],
  },
  {
    name: "my_assignments",
    args: { project_id: "p1", limit: 5, offset: 10, status: "submitted" },
    resource: "tasks",
    method: "myAssignments",
    params: ["p1", { limit: 5, offset: 10, status: "submitted" }],
  },
  {
    name: "next_arbitration",
    args: { project_id: "p1" },
    resource: "arbitration",
    method: "next",
    params: ["p1"],
  },
  {
    name: "submit_arbitration",
    args: { pair_id: "pair1", grade: 2, reason: "settles the disagreement" },
    resource: "arbitration",
    method: "submit",
    params: ["pair1", { grade: 2, reason: "settles the disagreement" }],
  },
];

describe("participateTools resource calls", () => {
  it.each(requestCases)(
    "$name calls $resource.$method",
    async ({ name, args, resource, method, params }) => {
      const { client, mocks } = fakeClient(shape);

      const result = await findTool(name).handler(client, args);

      expect(mocks[resource]![method]).toHaveBeenCalledTimes(1);
      expect(mocks[resource]![method]).toHaveBeenCalledWith(...params);
      expect(totalCalls(mocks)).toBe(1);
      expect(result).toEqual({ ok: true });
    },
  );

  it("exports exactly the eight participation tools", () => {
    expect(participateTools.map((tool) => tool.name)).toEqual([
      "start_exam",
      "next_exam_question",
      "submit_exam_answer",
      "next_task",
      "submit_task",
      "my_assignments",
      "next_arbitration",
      "submit_arbitration",
    ]);
  });
});

describe("participateTools schemas", () => {
  const requiredPathIds: Array<{ name: string; key: string }> = [
    { name: "start_exam", key: "project_id" },
    { name: "next_exam_question", key: "project_id" },
    { name: "submit_exam_answer", key: "assignment_id" },
    { name: "next_task", key: "project_id" },
    { name: "submit_task", key: "assignment_id" },
    { name: "my_assignments", key: "project_id" },
    { name: "next_arbitration", key: "project_id" },
    { name: "submit_arbitration", key: "pair_id" },
  ];

  it.each(requiredPathIds)("$name rejects a missing $key", ({ name, key }) => {
    const parsed = z.object(findTool(name).schema).safeParse({});
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.path[0] === key)).toBe(true);
    }
  });

  it("accepts a valid project id for a path-only tool", () => {
    const parsed = z
      .object(findTool("next_task").schema)
      .safeParse({ project_id: "p1" });
    expect(parsed.success).toBe(true);
  });

  it("submit_task requires an integer grade and accepts an optional reason", () => {
    const schema = z.object(findTool("submit_task").schema);
    expect(schema.safeParse({ assignment_id: "a1" }).success).toBe(false);
    expect(
      schema.safeParse({ assignment_id: "a1", grade: 1.5 }).success,
    ).toBe(false);
    expect(schema.safeParse({ assignment_id: "a1", grade: 2 }).success).toBe(true);
    expect(
      schema.safeParse({ assignment_id: "a1", grade: 2, reason: "ok" }).success,
    ).toBe(true);
  });

  it("submit_exam_answer accepts grade with an optional reason", () => {
    const schema = z.object(findTool("submit_exam_answer").schema);
    expect(schema.safeParse({ assignment_id: "a1" }).success).toBe(false);
    expect(schema.safeParse({ assignment_id: "a1", grade: 1 }).success).toBe(true);
    expect(
      schema.safeParse({ assignment_id: "a1", grade: 1, reason: "why" }).success,
    ).toBe(true);
  });

  it("submit_arbitration always requires a non-empty reason", () => {
    const schema = z.object(findTool("submit_arbitration").schema);
    expect(schema.safeParse({ pair_id: "pair1", grade: 2 }).success).toBe(false);
    expect(
      schema.safeParse({ pair_id: "pair1", grade: 2, reason: "" }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ pair_id: "pair1", grade: 2, reason: "because" }).success,
    ).toBe(true);
  });

  it("my_assignments validates and coerces the worker query schema", () => {
    const schema = z.object(findTool("my_assignments").schema);
    expect(
      schema.safeParse({
        project_id: "p1",
        limit: "10",
        offset: "0",
        status: "assigned",
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ project_id: "p1", status: "unknown" }).success,
    ).toBe(false);
    expect(schema.safeParse({ project_id: "p1", limit: 0 }).success).toBe(false);
    expect(schema.safeParse({ project_id: "p1", limit: 101 }).success).toBe(false);
  });
});

describe("participateTools descriptions", () => {
  it("start_exam documents idempotent resume of an unanswered batch", () => {
    const description = findTool("start_exam").description;
    expect(description).toMatch(/idempotent/i);
    expect(description).toMatch(/unanswered exam batch/i);
  });

  it("next_task documents the rater role, exam prerequisite, and remediation", () => {
    const description = findTool("next_task").description;
    expect(description).toMatch(/rater role/i);
    expect(description).toMatch(/admission exam/i);
    expect(description).toContain("start_exam");
    expect(description).toMatch(/suspend/i);
    expect(description).toContain("required");
  });

  it("submit_task documents that grade < 2 requires a reason", () => {
    const description = findTool("submit_task").description;
    expect(description).toMatch(/grade < 2/i);
    expect(description).toMatch(/reason/i);
  });
});
