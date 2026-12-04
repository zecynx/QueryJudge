import { describe, expect, it } from "vitest";

import { gateLabel, latestRunByConfig } from "./llmRoster";

function config(id: string, model = "gpt-4o-mini", promptVersion = 1) {
  return { id, model, prompt_version: promptVersion };
}

function run(
  id: string,
  configId: string,
  createdAt: string,
  confidenceGate: number | null,
  overrides: Partial<{
    status: string;
    model: string;
    prompt_version: number;
  }> = {},
) {
  return {
    id,
    llm_config_id: configId,
    created_at: createdAt,
    confidence_gate: confidenceGate,
    status: "done",
    model: "gpt-4o-mini",
    prompt_version: 1,
    ...overrides,
  };
}

const CONFIGS = [config("c1"), config("c2")];

describe("latestRunByConfig", () => {
  it("keeps the newest matching run per config", () => {
    const latest = latestRunByConfig(
      [
        run("run-old", "c1", "2026-12-01T00:00:00.000Z", 1),
        run("run-new", "c1", "2026-12-03T00:00:00.000Z", 0),
        run("run-c2", "c2", "2026-12-02T00:00:00.000Z", null),
      ],
      CONFIGS,
    );

    expect(latest.c1?.id).toBe("run-new");
    expect(latest.c2?.id).toBe("run-c2");
  });

  it("breaks equal timestamps by run id so the selection is stable", () => {
    const latest = latestRunByConfig(
      [
        run("run-a", "c1", "2026-12-03T00:00:00.000Z", 0),
        run("run-b", "c1", "2026-12-03T00:00:00.000Z", 1),
      ],
      [config("c1")],
    );

    expect(latest.c1?.id).toBe("run-b");
  });

  it("returns undefined for configs without a matching run", () => {
    const latest = latestRunByConfig(
      [run("run-old", "c1", "2026-12-01T00:00:00.000Z", 1)],
      CONFIGS,
    );

    expect(latest.c1?.id).toBe("run-old");
    expect(latest.c2).toBeUndefined();
  });

  it("ignores a newer run from a different model", () => {
    const latest = latestRunByConfig(
      [
        run("run-current", "c1", "2026-12-01T00:00:00.000Z", 1),
        run("run-new-model", "c1", "2026-12-03T00:00:00.000Z", 0, {
          model: "gpt-4o",
        }),
      ],
      [config("c1", "gpt-4o-mini", 1)],
    );

    expect(latest.c1?.id).toBe("run-current");
  });

  it("ignores a newer run from a different prompt version", () => {
    const latest = latestRunByConfig(
      [
        run("run-current", "c1", "2026-12-01T00:00:00.000Z", 1),
        run("run-new-prompt", "c1", "2026-12-03T00:00:00.000Z", 0, {
          prompt_version: 2,
        }),
      ],
      [config("c1", "gpt-4o-mini", 1)],
    );

    expect(latest.c1?.id).toBe("run-current");
  });

  it("ignores a newer running run", () => {
    const latest = latestRunByConfig(
      [
        run("run-done", "c1", "2026-12-01T00:00:00.000Z", 1),
        run("run-running", "c1", "2026-12-03T00:00:00.000Z", null, {
          status: "running",
        }),
      ],
      [config("c1")],
    );

    expect(latest.c1?.id).toBe("run-done");
  });

  it("returns undefined when no run matches the current model and prompt", () => {
    const latest = latestRunByConfig(
      [
        run("run-stale-model", "c1", "2026-12-03T00:00:00.000Z", 1, {
          model: "gpt-4o",
        }),
        run("run-stale-prompt", "c1", "2026-12-03T00:00:00.000Z", 1, {
          prompt_version: 2,
        }),
        run("run-running", "c1", "2026-12-03T00:00:00.000Z", null, {
          status: "running",
        }),
      ],
      [config("c1", "gpt-4o-mini", 1)],
    );

    expect(latest.c1).toBeUndefined();
    expect(gateLabel(latest.c1)).toBe("无数据");
  });

  it("returns an empty record when there are no runs", () => {
    expect(latestRunByConfig([], CONFIGS)).toEqual({});
  });
});

describe("gateLabel", () => {
  it("labels a missing run as no data", () => {
    expect(gateLabel(undefined)).toBe("无数据");
  });

  it("labels a passed gate as 通过", () => {
    expect(gateLabel({ confidence_gate: 1 })).toBe("通过");
  });

  it("labels a failed gate as 未通过", () => {
    expect(gateLabel({ confidence_gate: 0 })).toBe("未通过");
  });

  it("labels a run without gate data as no data", () => {
    expect(gateLabel({ confidence_gate: null })).toBe("无数据");
  });
});
