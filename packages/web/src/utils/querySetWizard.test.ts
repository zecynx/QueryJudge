import { describe, expect, it } from "vitest";
import {
  buildSpec,
  estimatedPairs,
  needsSizeWarning,
  SOFT_WARN_QUERY_COUNT,
  type WizardState,
} from "./querySetWizard";

describe("buildSpec", () => {
  it("builds a random spec with filters translated to snake_case", () => {
    const state: WizardState = {
      method: "random",
      size: 500,
      seed: 42,
      category: "数码",
      queryType: "navigational",
    };
    expect(buildSpec(state)).toEqual({
      ok: true,
      spec: {
        method: "random",
        size: 500,
        seed: 42,
        filters: { category: "数码", query_type: "navigational" },
      },
    });
  });

  it("builds a pps spec without a filters key when no filter is set", () => {
    const state: WizardState = { method: "pps", size: 300, seed: 7 };
    expect(buildSpec(state)).toEqual({
      ok: true,
      spec: { method: "pps", size: 300, seed: 7 },
    });
  });

  it("drops empty-string filters instead of emitting them", () => {
    const state: WizardState = { method: "random", size: 100, seed: 0, category: "  " };
    expect(buildSpec(state)).toEqual({
      ok: true,
      spec: { method: "random", size: 100, seed: 0 },
    });
  });

  it("builds a stratified auto_quantile spec, leaving tiers to server defaults", () => {
    const state: WizardState = {
      method: "stratified",
      seed: 1,
      strataMode: "auto_quantile",
      quota: { head: 100, mid: 200, tail: 300 },
    };
    expect(buildSpec(state)).toEqual({
      ok: true,
      spec: {
        method: "stratified",
        seed: 1,
        strata: { mode: "auto_quantile", quota: { head: 100, mid: 200, tail: 300 } },
      },
    });
  });

  it("builds a stratified manual spec translating minFreq to min_freq", () => {
    const state: WizardState = {
      method: "stratified",
      seed: 9,
      strataMode: "manual",
      manualBoundaries: [
        { key: "高频", minFreq: 100 },
        { key: "低频", minFreq: 0 },
      ],
      quota: { 高频: 50, 低频: 50 },
    };
    expect(buildSpec(state)).toEqual({
      ok: true,
      spec: {
        method: "stratified",
        seed: 9,
        strata: {
          mode: "manual",
          boundaries: [
            { key: "高频", min_freq: 100 },
            { key: "低频", min_freq: 0 },
          ],
          quota: { 高频: 50, 低频: 50 },
        },
      },
    });
  });

  it("rejects a negative or non-integer seed", () => {
    expect(buildSpec({ method: "random", size: 100, seed: -1 })).toEqual({
      ok: false,
      errors: ["随机种子必须是非负整数"],
    });
    expect(buildSpec({ method: "random", size: 100, seed: 1.5 })).toEqual({
      ok: false,
      errors: ["随机种子必须是非负整数"],
    });
  });

  it("rejects a missing size", () => {
    expect(buildSpec({ method: "random", seed: 1 })).toEqual({
      ok: false,
      errors: ["请填写抽样数量"],
    });
  });

  it("rejects a non-integer size", () => {
    expect(buildSpec({ method: "pps", size: 2.5, seed: 1 })).toEqual({
      ok: false,
      errors: ["抽样数量必须为整数"],
    });
  });

  it("rejects a size below 1", () => {
    expect(buildSpec({ method: "random", size: 0, seed: 1 })).toEqual({
      ok: false,
      errors: ["抽样数量不能小于 1"],
    });
  });

  it("rejects a size above 50000", () => {
    expect(buildSpec({ method: "random", size: 50001, seed: 1 })).toEqual({
      ok: false,
      errors: ["抽样数量不能超过 50000"],
    });
  });

  it("rejects stratified without a strata mode", () => {
    expect(buildSpec({ method: "stratified", seed: 1, quota: { head: 10 } })).toEqual({
      ok: false,
      errors: ["请选择分层方式"],
    });
  });

  it("rejects an empty or all-zero quota", () => {
    expect(
      buildSpec({ method: "stratified", seed: 1, strataMode: "auto_quantile", quota: {} }),
    ).toEqual({ ok: false, errors: ["至少需要一个分层配额大于 0"] });
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "auto_quantile",
        quota: { head: 0, mid: 0 },
      }),
    ).toEqual({ ok: false, errors: ["至少需要一个分层配额大于 0"] });
  });

  it("rejects a negative or non-integer quota value", () => {
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "auto_quantile",
        quota: { head: -5, mid: 10 },
      }),
    ).toEqual({ ok: false, errors: ["分层「head」的配额必须是非负整数"] });
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "auto_quantile",
        quota: { head: 1.5, mid: 10 },
      }),
    ).toEqual({ ok: false, errors: ["分层「head」的配额必须是非负整数"] });
  });

  it("rejects manual mode without boundaries", () => {
    expect(
      buildSpec({ method: "stratified", seed: 1, strataMode: "manual", quota: { a: 1 } }),
    ).toEqual({ ok: false, errors: ["请至少添加一个分段边界"] });
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "manual",
        manualBoundaries: [],
        quota: { a: 1 },
      }),
    ).toEqual({ ok: false, errors: ["请至少添加一个分段边界"] });
  });

  it("rejects an empty boundary key", () => {
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "manual",
        manualBoundaries: [{ key: "", minFreq: 10 }],
        quota: { a: 1 },
      }),
    ).toEqual({ ok: false, errors: ["分段名称不能为空"] });
  });

  it("rejects duplicate boundary keys", () => {
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "manual",
        manualBoundaries: [
          { key: "高频", minFreq: 100 },
          { key: "高频", minFreq: 10 },
        ],
        quota: { 高频: 1 },
      }),
    ).toEqual({ ok: false, errors: ["分段名称不能重复"] });
  });

  it("rejects a negative or non-finite minFreq", () => {
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "manual",
        manualBoundaries: [{ key: "低频", minFreq: -1 }],
        quota: { 低频: 1 },
      }),
    ).toEqual({ ok: false, errors: ["分段「低频」的下限必须是非负数"] });
    expect(
      buildSpec({
        method: "stratified",
        seed: 1,
        strataMode: "manual",
        manualBoundaries: [{ key: "低频", minFreq: Number.NaN }],
        quota: { 低频: 1 },
      }),
    ).toEqual({ ok: false, errors: ["分段「低频」的下限必须是非负数"] });
  });

  it("accumulates multiple errors instead of failing fast", () => {
    expect(buildSpec({ method: "random", size: 0, seed: -1 })).toEqual({
      ok: false,
      errors: ["随机种子必须是非负整数", "抽样数量不能小于 1"],
    });
  });
});

describe("estimatedPairs", () => {
  it("multiplies member count by top N", () => {
    expect(estimatedPairs(3000, 20)).toBe(60000);
  });
});

describe("needsSizeWarning", () => {
  it("warns only above the soft threshold", () => {
    expect(needsSizeWarning(2000)).toBe(false);
    expect(needsSizeWarning(2001)).toBe(true);
  });
});

describe("SOFT_WARN_QUERY_COUNT", () => {
  it("is 2000", () => {
    expect(SOFT_WARN_QUERY_COUNT).toBe(2000);
  });
});
