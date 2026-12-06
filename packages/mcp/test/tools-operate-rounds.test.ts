import { describe, expect, it } from "vitest";
import { z } from "zod";
import { operateRoundsTools } from "../src/tools/operate-rounds.js";
import type { ToolDef } from "../src/tools/types.js";
import { fakeClient, totalCalls, type ResourceCase } from "./fake-client.js";

function findTool(name: string): ToolDef {
  const tool = operateRoundsTools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`missing tool: ${name}`);
  }
  return tool;
}

const shape = {
  rounds: [
    "list",
    "get",
    "create",
    "start",
    "progress",
    "importResults",
    "retryFetch",
    "retryAnnotate",
    "fallbackToHuman",
    "invalidations",
    "resolveInvalidations",
    "resample",
  ],
  llmCalibrations: ["run", "list", "get", "retry"],
} as const;

// Special characters must reach the worker untouched: the ApiClient alone
// JSON.stringify's the body, and import-results content is raw file text.
const specialContent =
  'query,product_id,title,rank\n"red \\"shoes\\" 👍 中文","p1","Title, with comma",1\n';

const requestCases: ResourceCase[] = [
  {
    name: "list_rounds",
    args: { project_id: "p1" },
    resource: "rounds",
    method: "list",
    params: ["p1"],
  },
  {
    name: "get_round",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "get",
    params: ["r1"],
  },
  {
    name: "create_round",
    args: { project_id: "p1", name: "Round 1" },
    resource: "rounds",
    method: "create",
    params: ["p1", { name: "Round 1" }],
  },
  {
    name: "create_round",
    args: {
      project_id: "p1",
      name: "Search round",
      search_source_id: "src1",
      query_set_id: "set1",
      top_n: 10,
      judging: { mode: "human_llm", llm_config_ids: ["c1"] },
    },
    resource: "rounds",
    method: "create",
    params: [
      "p1",
      {
        name: "Search round",
        search_source_id: "src1",
        query_set_id: "set1",
        top_n: 10,
        judging: { mode: "human_llm", llm_config_ids: ["c1"] },
      },
    ],
  },
  {
    name: "create_round",
    args: {
      project_id: "p1",
      name: "Panel round",
      judging: { mode: "llm_panel", llm_config_ids: ["c1", "c2"] },
    },
    resource: "rounds",
    method: "create",
    params: [
      "p1",
      {
        name: "Panel round",
        judging: { mode: "llm_panel", llm_config_ids: ["c1", "c2"] },
      },
    ],
  },
  {
    name: "start_round",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "start",
    params: ["r1"],
  },
  {
    name: "get_round_progress",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "progress",
    params: ["r1"],
  },
  {
    name: "import_results",
    args: { round_id: "r1", format: "csv", content: specialContent },
    resource: "rounds",
    method: "importResults",
    params: ["r1", { format: "csv", content: specialContent }],
  },
  {
    name: "import_results",
    args: { round_id: "r1", format: "jsonl", content: "" },
    resource: "rounds",
    method: "importResults",
    params: ["r1", { format: "jsonl", content: "" }],
  },
  {
    name: "retry_round_fetch",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "retryFetch",
    params: ["r1"],
  },
  {
    name: "retry_llm_annotate",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "retryAnnotate",
    params: ["r1"],
  },
  {
    name: "fallback_llm_to_human",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "fallbackToHuman",
    params: ["r1"],
  },
  {
    name: "list_invalidations",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "invalidations",
    params: ["r1"],
  },
  {
    name: "resolve_invalidations",
    args: { round_id: "r1", pair_ids: ["pair1", "pair2"], action: "rejudge" },
    resource: "rounds",
    method: "resolveInvalidations",
    params: ["r1", { pair_ids: ["pair1", "pair2"], action: "rejudge" }],
  },
  {
    name: "resolve_invalidations",
    args: {
      round_id: "r1",
      pair_ids: ["pair1"],
      action: "reuse",
      reason: "same product, unchanged",
    },
    resource: "rounds",
    method: "resolveInvalidations",
    params: [
      "r1",
      {
        pair_ids: ["pair1"],
        action: "reuse",
        reason: "same product, unchanged",
      },
    ],
  },
  {
    name: "start_resample",
    args: { round_id: "r1" },
    resource: "rounds",
    method: "resample",
    params: ["r1"],
  },
  {
    name: "run_llm_calibration",
    args: { project_id: "p1", config_id: "c1" },
    resource: "llmCalibrations",
    method: "run",
    params: ["p1", "c1"],
  },
  {
    name: "list_llm_calibrations",
    args: { project_id: "p1" },
    resource: "llmCalibrations",
    method: "list",
    params: ["p1"],
  },
  {
    name: "get_llm_calibration",
    args: { project_id: "p1", run_id: "run1" },
    resource: "llmCalibrations",
    method: "get",
    params: ["p1", "run1"],
  },
  {
    name: "retry_llm_calibration",
    args: { project_id: "p1", run_id: "run1" },
    resource: "llmCalibrations",
    method: "retry",
    params: ["p1", "run1"],
  },
];

describe("operateRoundsTools resource calls", () => {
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

  it("import_results passes special-character content through unchanged", async () => {
    const { client, mocks } = fakeClient(shape);

    await findTool("import_results").handler(client, {
      round_id: "r1",
      format: "csv",
      content: specialContent,
    });

    const body = mocks.rounds!.importResults!.mock.calls[0]![1] as {
      format: string;
      content: string;
    };
    expect(body.content).toBe(specialContent);
    expect(body.content).toContain('\\"shoes\\"');
    expect(body.content).toContain("👍");
    expect(body.content).toContain("Title, with comma");
  });

  it("forwards path ids raw; the api-client resource encodes them", async () => {
    const { client, mocks } = fakeClient(shape);

    await findTool("get_llm_calibration").handler(client, {
      project_id: "p/1?#",
      run_id: "run/2",
    });

    expect(mocks.llmCalibrations!.get).toHaveBeenCalledWith("p/1?#", "run/2");
    expect(totalCalls(mocks)).toBe(1);
  });

  it("exports exactly the sixteen rounds/llm operate tools in table order", () => {
    expect(operateRoundsTools.map((tool) => tool.name)).toEqual([
      "list_rounds",
      "get_round",
      "create_round",
      "start_round",
      "get_round_progress",
      "import_results",
      "retry_round_fetch",
      "retry_llm_annotate",
      "fallback_llm_to_human",
      "list_invalidations",
      "resolve_invalidations",
      "start_resample",
      "run_llm_calibration",
      "list_llm_calibrations",
      "get_llm_calibration",
      "retry_llm_calibration",
    ]);
  });
});

describe("operateRoundsTools schemas", () => {
  const rejected: Array<{
    name: string;
    args: Record<string, unknown>;
    key: string;
  }> = [
    { name: "list_rounds", args: {}, key: "project_id" },
    { name: "get_round", args: {}, key: "round_id" },
    { name: "create_round", args: { project_id: "p1" }, key: "name" },
    { name: "start_round", args: {}, key: "round_id" },
    { name: "get_round_progress", args: {}, key: "round_id" },
    {
      name: "import_results",
      args: { round_id: "r1", format: "csv" },
      key: "content",
    },
    { name: "retry_round_fetch", args: {}, key: "round_id" },
    { name: "retry_llm_annotate", args: {}, key: "round_id" },
    { name: "fallback_llm_to_human", args: {}, key: "round_id" },
    { name: "list_invalidations", args: {}, key: "round_id" },
    {
      name: "resolve_invalidations",
      args: { round_id: "r1", pair_ids: [], action: "rejudge" },
      key: "pair_ids",
    },
    { name: "start_resample", args: {}, key: "round_id" },
    { name: "run_llm_calibration", args: { project_id: "p1" }, key: "config_id" },
    { name: "list_llm_calibrations", args: {}, key: "project_id" },
    { name: "get_llm_calibration", args: { project_id: "p1" }, key: "run_id" },
    { name: "retry_llm_calibration", args: { project_id: "p1" }, key: "run_id" },
  ];

  it.each(rejected)("$name rejects invalid $key", ({ name, args, key }) => {
    const parsed = z.object(findTool(name).schema).safeParse(args);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.path.includes(key))).toBe(
        true,
      );
    }
  });

  it("path-only tools accept a valid id and reject an empty one", () => {
    for (const name of [
      "start_round",
      "get_round_progress",
      "retry_round_fetch",
      "retry_llm_annotate",
      "fallback_llm_to_human",
      "list_invalidations",
      "start_resample",
    ]) {
      const schema = z.object(findTool(name).schema);
      expect(schema.safeParse({ round_id: "r1" }).success).toBe(true);
      expect(schema.safeParse({ round_id: "" }).success).toBe(false);
    }
  });

  it("create_round accepts every judging mode and bounds its fields", () => {
    const schema = z.object(findTool("create_round").schema);
    expect(
      schema.safeParse({ project_id: "p1", name: "Human" }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "Pair",
        judging: { mode: "human_llm", llm_config_ids: ["c1"] },
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "Panel",
        judging: { mode: "llm_panel", llm_config_ids: ["c1", "c2"] },
      }).success,
    ).toBe(true);
    // llm_config_ids defaults to [] when omitted.
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "Panel default ids",
        judging: { mode: "llm_panel" },
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "Bad mode",
        judging: { mode: "robot" },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "Too many ids",
        judging: { mode: "llm_panel", llm_config_ids: ["a", "b", "c"] },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        project_id: "p1",
        name: "Unknown judging key",
        judging: { mode: "human", extra: true },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ project_id: "p1", name: "" }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ project_id: "p1", name: "x".repeat(201) }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ project_id: "p1", name: "Top 0", top_n: 0 }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ project_id: "p1", name: "Top 101", top_n: 101 }).success,
    ).toBe(false);
  });

  it("created-round schema does not expose a judging update path", () => {
    // The worker has no round PATCH endpoint; the tool table must not invent
    // a judging-mode update tool.
    expect(
      operateRoundsTools.some((tool) => tool.name === "update_round"),
    ).toBe(false);
  });

  it("import_results accepts csv/jsonl including empty content", () => {
    const schema = z.object(findTool("import_results").schema);
    expect(
      schema.safeParse({ round_id: "r1", format: "csv", content: "a,b" })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ round_id: "r1", format: "jsonl", content: "" }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ round_id: "r1", format: "xlsx", content: "" }).success,
    ).toBe(false);
  });

  it("resolve_invalidations validates a non-empty batch and the action enum", () => {
    const schema = z.object(findTool("resolve_invalidations").schema);
    expect(
      schema.safeParse({ round_id: "r1", pair_ids: ["p1"], action: "rejudge" })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({
        round_id: "r1",
        pair_ids: ["p1"],
        action: "reuse",
        reason: "unchanged",
      }).success,
    ).toBe(true);
    // Reason is optional at the schema layer; the worker enforces it for
    // reuse (400 reason_required), stated in the description.
    expect(
      schema.safeParse({ round_id: "r1", pair_ids: ["p1"], action: "reuse" })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ round_id: "r1", pair_ids: ["p1"], action: "discard" })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({ round_id: "r1", pair_ids: [""], action: "rejudge" })
        .success,
    ).toBe(false);
  });
});

describe("operateRoundsTools descriptions", () => {
  it("every description states the endpoint's role requirement", () => {
    for (const tool of operateRoundsTools) {
      expect(tool.description).toMatch(
        /tenant_admin|project_manager|authenticated/i,
      );
    }
  });

  it("login-only reads are explicitly marked as not requiring a manager role", () => {
    for (const name of ["list_rounds", "get_round", "get_round_progress"]) {
      const description = findTool(name).description;
      expect(description).toMatch(/authenticated/i);
      expect(description).toMatch(/no project_manager|do not require/i);
    }
  });

  it("management tools name the manager roles", () => {
    for (const tool of operateRoundsTools) {
      if (
        tool.name === "list_rounds" ||
        tool.name === "get_round" ||
        tool.name === "get_round_progress"
      ) {
        continue;
      }
      expect(tool.description).toMatch(/tenant_admin or project_manager/i);
    }
  });

  it("create_round documents the immutable judging mode and llm_panel rule", () => {
    const description = findTool("create_round").description;
    expect(description).toMatch(/cannot be changed|immutable/i);
    expect(description).toMatch(/llm_panel/);
    expect(description).toMatch(/exactly two|two distinct/i);
    expect(description).toMatch(/enabled/i);
    expect(description).toMatch(/human_llm/);
  });

  it("start_round documents the unresolved_invalidations prerequisite", () => {
    const description = findTool("start_round").description;
    expect(description).toContain("unresolved_invalidations");
    expect(description).toContain("resolve_invalidations");
    expect(description).toMatch(/409/);
  });

  it("fallback_llm_to_human documents demotion and idempotence", () => {
    const description = findTool("fallback_llm_to_human").description;
    expect(description).toMatch(/idempotent/i);
    expect(description).toMatch(/human/i);
    expect(description).toMatch(/failed/i);
  });

  it("resolve_invalidations documents that reuse requires a reason", () => {
    const description = findTool("resolve_invalidations").description;
    expect(description).toMatch(/reuse/);
    expect(description).toMatch(/reason_required|requires a non-empty reason/i);
  });

  it("import_results documents the csv/jsonl body", () => {
    const description = findTool("import_results").description;
    expect(description).toMatch(/csv/);
    expect(description).toMatch(/jsonl/);
    expect(description).toContain("content");
  });
});
