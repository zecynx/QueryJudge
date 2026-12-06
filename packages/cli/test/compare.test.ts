import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  MetricsOptions,
  QueryJudgeClient,
  Round,
  RoundMetrics,
  RoundStatus,
} from "@queryjudge/api-client";
import { describe, expect, it } from "vitest";
import {
  compareMetricSets,
  type BaselineSnapshot,
  type MetricSet,
} from "../src/compare";
import {
  EXIT_OK,
  EXIT_REGRESSION,
  EXIT_RUNTIME,
  EXIT_USAGE,
  main,
  type CliDeps,
} from "../src/main";

const EPS = 1e-9;

function set(
  overall: number | null,
  perQuery: Record<string, number> = {},
  k = 10,
): MetricSet {
  return {
    k,
    overall,
    perQuery: new Map(
      Object.entries(perQuery).map(([id, ndcgAtK]) => [
        id,
        { queryText: `${id}-text`, ndcgAtK },
      ]),
    ),
  };
}

describe("compareMetricSets", () => {
  it("passes exactly at the tolerated overall drop and fails at -max_drop - EPSILON", () => {
    const exact = compareMetricSets(set(0.25), set(0), {
      maxDrop: 0.25,
      maxQueryDrop: null,
    });
    expect(exact.overall_delta).toBe(-0.25);
    expect(exact.pass).toBe(true);

    const past = compareMetricSets(set(0.25), set(-1e-9), {
      maxDrop: 0.25,
      maxQueryDrop: null,
    });
    expect(past.overall_delta).toBe(-0.25 - 1e-9);
    expect(past.pass).toBe(false);
  });

  it("passes exactly at the tolerated overall drop", () => {
    const r = compareMetricSets(set(0.8), set(0.78), {
      maxDrop: 0.02,
      maxQueryDrop: null,
    });
    expect(r.overall_delta).toBeCloseTo(-0.02, 10);
    expect(r.pass).toBe(true);
  });

  it("fails just past the tolerated overall drop", () => {
    const r = compareMetricSets(set(0.8), set(0.779), {
      maxDrop: 0.02,
      maxQueryDrop: null,
    });
    expect(r.pass).toBe(false);
    expect(r.overall_delta).toBeLessThan(-0.02 - EPS);
  });

  it("fails only on shared queries when maxQueryDrop is on", () => {
    const baseline = set(0.8, { q1: 0.9, q2: 0.8 });
    const current = set(0.8, { q1: 0.7, q3: 0.1 });
    const r = compareMetricSets(baseline, current, {
      maxDrop: 0.02,
      maxQueryDrop: 0.1,
    });
    expect(r.regressions.map((x) => x.query_id)).toEqual(["q1"]);
    expect(r.shared_queries).toBe(1);
  });

  it("passes exactly at the per-query tolerated drop and fails at -max - EPSILON", () => {
    const exact = compareMetricSets(
      set(0.5, { q1: 0.25 }),
      set(0.5, { q1: 0 }),
      { maxDrop: 0.02, maxQueryDrop: 0.25 },
    );
    expect(exact.regressions).toEqual([]);
    expect(exact.pass).toBe(true);

    const past = compareMetricSets(
      set(0.5, { q1: 0.25 }),
      set(0.5, { q1: -1e-9 }),
      { maxDrop: 0.02, maxQueryDrop: 0.25 },
    );
    expect(past.regressions.map((x) => x.query_id)).toEqual(["q1"]);
    expect(past.regressions[0].delta).toBe(-0.25 - 1e-9);
    expect(past.pass).toBe(false);
  });

  it("passes exactly at the per-query tolerated drop and fails just past it", () => {
    const exact = compareMetricSets(set(0.8, { q1: 0.9 }), set(0.8, { q1: 0.8 }), {
      maxDrop: 0.02,
      maxQueryDrop: 0.1,
    });
    expect(exact.regressions).toEqual([]);
    expect(exact.pass).toBe(true);

    const past = compareMetricSets(
      set(0.8, { q1: 0.9 }),
      set(0.8, { q1: 0.799 }),
      { maxDrop: 0.02, maxQueryDrop: 0.1 },
    );
    expect(past.regressions.map((x) => x.query_id)).toEqual(["q1"]);
    expect(past.pass).toBe(false);
  });

  it("treats a one-sided query as missing, not as a regression", () => {
    const r = compareMetricSets(
      set(0.8, { q1: 0.9, q2: 0.8 }),
      set(0.8, { q1: 0.9 }),
      { maxDrop: 0.02, maxQueryDrop: 0 },
    );
    expect(r.shared_queries).toBe(1);
    expect(r.regressions).toEqual([]);
    expect(r.pass).toBe(true);
  });

  it("fails when either overall metric is null", () => {
    expect(
      compareMetricSets(set(0.8), set(null), {
        maxDrop: 0.02,
        maxQueryDrop: null,
      }).pass,
    ).toBe(false);
  });
});

function round(
  id: string,
  status: RoundStatus,
  projectId = "p1",
  name = "n",
): Round {
  return {
    id,
    projectId,
    name,
    status,
    createdAt: "2026-01-01T00:00:00.000Z",
    pairCounts: {},
  };
}

interface FakeRounds {
  get?: (roundId: string) => Promise<Round>;
  metrics?: (roundId: string, opts?: MetricsOptions) => Promise<RoundMetrics>;
}

function fakeClient(overrides: FakeRounds): QueryJudgeClient {
  const unexpected = (name: string) => async () => {
    throw new Error(`unexpected rounds.${name} call`);
  };
  return {
    rounds: {
      get: overrides.get ?? unexpected("get"),
      metrics: overrides.metrics ?? unexpected("metrics"),
    },
  } as unknown as QueryJudgeClient;
}

function metricsFixture(
  roundId: string,
  overall: number | null,
  rows: Record<string, number> = {},
  extras: {
    k?: number;
    gain?: string;
    weight?: string;
    threshold?: number;
    includePerQuery?: boolean;
  } = {},
): RoundMetrics {
  const k = extras.k ?? 10;
  const key = String(k);
  const result: RoundMetrics = {
    round_id: roundId,
    status: "done",
    graded_pairs: 1,
    total_pairs: 1,
    ks: [k],
    gain: extras.gain ?? "exp",
    weight: extras.weight ?? "frequency",
    relevance_threshold: extras.threshold ?? 1,
    overall: { ndcg: { [key]: overall }, precision: {}, mrr: {} },
    by_category: {},
    by_query_type: {},
    coverage: {},
  };
  if (extras.includePerQuery !== false) {
    result.per_query = Object.entries(rows).map(([id, ndcg]) => ({
      query_id: id,
      query_text: `${id}-text`,
      ndcg: { [key]: ndcg },
    }));
  }
  return result;
}

function snapshot(overrides: Partial<BaselineSnapshot> = {}): BaselineSnapshot {
  return {
    format: "queryjudge.baseline/v1",
    created_at: "2026-12-05T12:00:00.000Z",
    project_id: "p1",
    round_id: "rbase",
    round_name: "base",
    round_status: "done",
    k: 10,
    gain: "exp",
    weight: "frequency",
    relevance_threshold: 1,
    overall_ndcg_at_k: 0.8,
    per_query: [
      { query_id: "q1", query_text: "red shoes", ndcg_at_k: 0.9 },
    ],
    ...overrides,
  };
}

function harness(client: QueryJudgeClient) {
  const out: string[] = [];
  const err: string[] = [];
  const cwd = mkdtempSync(join(tmpdir(), "qj-compare-"));
  const deps: Partial<CliDeps> = {
    env: {},
    home: mkdtempSync(join(tmpdir(), "qj-compare-home-")),
    cwd,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    client,
  };
  return {
    run: (argv: string[]) => main(argv, deps),
    out,
    err,
    cwd,
    writeSnapshot(overrides: Partial<BaselineSnapshot> = {}) {
      const path = join(cwd, "baseline.json");
      writeFileSync(path, JSON.stringify(snapshot(overrides)));
      return path;
    },
  };
}

describe("compare preconditions", () => {
  it("refuses to compare a round with itself", async () => {
    const h = harness(
      fakeClient({ get: async (id) => round(id, "done") }),
    );
    const code = await h.run(["compare", "r1", "--baseline-round", "r1"]);
    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("自身");
  });

  it("rejects a baseline round from another project", async () => {
    const h = harness(
      fakeClient({
        get: async (id) =>
          id === "r1" ? round("r1", "done", "p1") : round("r2", "done", "p2"),
      }),
    );
    const code = await h.run(["compare", "r1", "--baseline-round", "r2"]);
    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("项目");
  });

  it("refuses a non-done baseline round and points at round wait", async () => {
    const h = harness(
      fakeClient({
        get: async (id) =>
          id === "r1" ? round("r1", "done") : round("r2", "rating"),
      }),
    );
    const code = await h.run(["compare", "r1", "--baseline-round", "r2"]);
    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("qj round wait");
  });

  it("refuses a non-done current round", async () => {
    const h = harness(
      fakeClient({ get: async () => round("r1", "arbitrating") }),
    );
    const code = await h.run(["compare", "r1", "--baseline-round", "r2"]);
    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("qj round wait");
  });

  it("requires exactly one baseline source", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["compare", "r1"])).toBe(EXIT_USAGE);
    expect(
      await h.run([
        "compare",
        "r1",
        "--baseline",
        "b.json",
        "--baseline-round",
        "r2",
      ]),
    ).toBe(EXIT_USAGE);
  });

  it("rejects --max-query-drop together with --overall-only", async () => {
    const h = harness(fakeClient({}));
    const code = await h.run([
      "compare",
      "r1",
      "--baseline-round",
      "r2",
      "--overall-only",
      "--max-query-drop",
      "0.1",
    ]);
    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("--overall-only");
  });
});

describe("compare metrics handling", () => {
  it("fails loudly when metrics lack per_query", async () => {
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async (id) =>
          metricsFixture(id, 0.8, { q1: 0.9 }, { includePerQuery: false }),
      }),
    );

    const code = await h.run(["compare", "r1", "--baseline-round", "r2"]);

    expect(code).toBe(EXIT_RUNTIME);
    const error = h.err.join("");
    expect(error).toContain("per_query");
    expect(error).toContain("2.5.0");
  });

  it("degrades to overall-only when asked, without requesting per_query", async () => {
    const calls: Array<{ roundId: string; opts?: MetricsOptions }> = [];
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async (id, opts) => {
          calls.push({ roundId: id, opts });
          return metricsFixture(id, 0.8, {}, { includePerQuery: false });
        },
      }),
    );

    const code = await h.run([
      "compare",
      "r1",
      "--baseline-round",
      "r2",
      "--overall-only",
      "--json",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.opts?.perQuery).toBeUndefined();
    }
    const parsed = JSON.parse(h.out.join(""));
    expect(parsed.per_query_included).toBe(false);
    expect(parsed.thresholds.max_query_drop).toBeNull();
    expect(parsed.shared_queries).toBe(0);
  });
});

describe("compare from a snapshot file", () => {
  it("uses the snapshot settings and prints a stable Comparison", async () => {
    const calls: Array<{ roundId: string; opts?: MetricsOptions }> = [];
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done", "p1", "checkout-v2"),
        metrics: async (id, opts) => {
          calls.push({ roundId: id, opts });
          return metricsFixture(id, 0.79, { q1: 0.85 }, { k: 7 });
        },
      }),
    );
    const path = h.writeSnapshot({
      k: 7,
      gain: "linear",
      weight: "none",
      relevance_threshold: 2,
    });

    const code = await h.run([
      "compare",
      "r1",
      "--baseline",
      path,
      "--json",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual([
      {
        roundId: "r1",
        opts: {
          k: [7],
          perQuery: true,
          gain: "linear",
          weight: "none",
          relevanceThreshold: 2,
        },
      },
    ]);
    const parsed = JSON.parse(h.out.join(""));
    expect(parsed.format).toBe("queryjudge.comparison/v1");
    expect(parsed.k).toBe(7);
    expect(parsed.baseline).toEqual({
      source: "file",
      round_id: "rbase",
      overall_ndcg_at_k: 0.8,
    });
    expect(parsed.current).toEqual({
      round_id: "r1",
      overall_ndcg_at_k: 0.79,
    });
    expect(parsed.overall_delta).toBeCloseTo(-0.01, 12);
    expect(parsed.thresholds).toEqual({
      max_drop: 0.02,
      max_query_drop: null,
    });
    expect(parsed.regressions).toEqual([]);
    expect(parsed.shared_queries).toBe(1);
    expect(parsed.per_query_included).toBe(true);
    expect(parsed.pass).toBe(true);
  });

  it("exits 1 on a regression and renders the human summary", async () => {
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async (id) => metricsFixture(id, 0.7, { q1: 0.8 }),
      }),
    );
    const path = h.writeSnapshot();

    const code = await h.run(["compare", "r1", "--baseline", path]);

    expect(code).toBe(EXIT_REGRESSION);
    const output = h.out.join("");
    expect(output).toContain("baseline");
    expect(output).toContain("current");
    expect(output).toContain("overall delta");
    expect(output).toContain("fail");
  });

  it("rejects a snapshot whose k conflicts with an explicit --k", async () => {
    const h = harness(
      fakeClient({ get: async (id) => round(id, "done") }),
    );
    const path = h.writeSnapshot({ k: 10 });

    const code = await h.run([
      "compare",
      "r1",
      "--baseline",
      path,
      "--k",
      "5",
    ]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("k");
  });

  it("rejects an unknown snapshot format", async () => {
    const h = harness(
      fakeClient({ get: async (id) => round(id, "done") }),
    );
    const path = join(h.cwd, "bad.json");
    writeFileSync(
      path,
      JSON.stringify(snapshot({ format: "queryjudge.baseline/v2" as never })),
    );

    const code = await h.run(["compare", "r1", "--baseline", path]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("快照格式");
  });

  it("refuses a snapshot captured from the current round", async () => {
    const h = harness(
      fakeClient({ get: async () => round("r1", "done", "p1") }),
    );
    const path = h.writeSnapshot({ round_id: "r1" });

    const code = await h.run(["compare", "r1", "--baseline", path]);

    expect(code).toBe(EXIT_USAGE);
    const error = h.err.join("");
    expect(error).toContain("r1");
    expect(error).toContain("自身");
  });

  it("rejects a snapshot from another project", async () => {
    const h = harness(
      fakeClient({ get: async () => round("r1", "done", "p1") }),
    );
    const path = h.writeSnapshot({ project_id: "p2" });

    const code = await h.run(["compare", "r1", "--baseline", path]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("项目");
  });

  it("rejects a snapshot with a missing field", async () => {
    const h = harness(
      fakeClient({ get: async (id) => round(id, "done") }),
    );
    const path = join(h.cwd, "bad.json");
    writeFileSync(
      path,
      JSON.stringify({ format: "queryjudge.baseline/v1" }),
    );

    const code = await h.run(["compare", "r1", "--baseline", path]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("缺少字段");
  });
});
