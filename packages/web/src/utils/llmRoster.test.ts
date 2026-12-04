import { describe, expect, it } from "vitest";

import { gateLabel, latestRunByConfig } from "./llmRoster";

function run(
  id: string,
  configId: string,
  createdAt: string,
  confidenceGate: number | null,
) {
  return {
    id,
    llm_config_id: configId,
    created_at: createdAt,
    confidence_gate: confidenceGate,
  };
}

describe("latestRunByConfig", () => {
  it("keeps the newest run per config", () => {
    const latest = latestRunByConfig([
      run("run-old", "c1", "2026-12-01T00:00:00.000Z", 1),
      run("run-new", "c1", "2026-12-03T00:00:00.000Z", 0),
      run("run-c2", "c2", "2026-12-02T00:00:00.000Z", null),
    ]);

    expect(latest.c1?.id).toBe("run-new");
    expect(latest.c2?.id).toBe("run-c2");
  });

  it("breaks equal timestamps by run id so the selection is stable", () => {
    const latest = latestRunByConfig([
      run("run-a", "c1", "2026-12-03T00:00:00.000Z", 0),
      run("run-b", "c1", "2026-12-03T00:00:00.000Z", 1),
    ]);

    expect(latest.c1?.id).toBe("run-b");
  });

  it("returns undefined for configs without a run", () => {
    const latest = latestRunByConfig([
      run("run-old", "c1", "2026-12-01T00:00:00.000Z", 1),
    ]);

    expect(latest.c1?.id).toBe("run-old");
    expect(latest.c2).toBeUndefined();
  });

  it("returns an empty record when there are no runs", () => {
    expect(latestRunByConfig([])).toEqual({});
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
