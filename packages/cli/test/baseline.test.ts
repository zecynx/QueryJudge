import { existsSync, mkdtempSync, readFileSync } from "node:fs";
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
  EXIT_OK,
  EXIT_RUNTIME,
  EXIT_USAGE,
  main,
  type CliDeps,
} from "../src/main";

function round(id: string, status: RoundStatus, projectId = "p1"): Round {
  return {
    id,
    projectId,
    name: "checkout-v1",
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
  overall: number | null = 0.8123,
  rows: Record<string, number> = { q1: 0.91 },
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
    round_id: "r1",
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
      query_text: id === "q1" ? "red shoes" : `${id}-text`,
      ndcg: { [key]: ndcg },
    }));
  }
  return result;
}

function harness(client: QueryJudgeClient) {
  const out: string[] = [];
  const err: string[] = [];
  const cwd = mkdtempSync(join(tmpdir(), "qj-baseline-"));
  const deps: Partial<CliDeps> = {
    env: {},
    home: mkdtempSync(join(tmpdir(), "qj-baseline-home-")),
    cwd,
    now: () => Date.parse("2026-12-06T01:02:03.000Z"),
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    client,
  };
  return {
    run: (argv: string[]) => main(argv, deps),
    out,
    err,
    cwd,
  };
}

describe("baseline save", () => {
  it("writes the response's actual settings and per-query metrics", async () => {
    const calls: Array<{ roundId: string; opts?: MetricsOptions }> = [];
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async (id, opts) => {
          calls.push({ roundId: id, opts });
          return metricsFixture(0.8123, { q1: 0.91 }, {
            gain: "linear",
            weight: "none",
            threshold: 2,
          });
        },
      }),
    );

    const code = await h.run(["baseline", "save", "r1", "-o", "baseline.json"]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual([
      { roundId: "r1", opts: { k: [10], perQuery: true } },
    ]);
    expect(
      JSON.parse(readFileSync(join(h.cwd, "baseline.json"), "utf8")),
    ).toEqual({
      format: "queryjudge.baseline/v1",
      created_at: "2026-12-06T01:02:03.000Z",
      project_id: "p1",
      round_id: "r1",
      round_name: "checkout-v1",
      round_status: "done",
      k: 10,
      gain: "linear",
      weight: "none",
      relevance_threshold: 2,
      overall_ndcg_at_k: 0.8123,
      per_query: [
        { query_id: "q1", query_text: "red shoes", ndcg_at_k: 0.91 },
      ],
    });
  });

  it("streams the snapshot to stdout with -o -", async () => {
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async () => metricsFixture(),
      }),
    );

    const code = await h.run(["baseline", "save", "r1", "-o", "-"]);

    expect(code).toBe(EXIT_OK);
    const parsed = JSON.parse(h.out.join(""));
    expect(parsed.format).toBe("queryjudge.baseline/v1");
    expect(parsed.per_query).toHaveLength(1);
  });

  it("forwards explicit metric flags", async () => {
    const calls: Array<{ roundId: string; opts?: MetricsOptions }> = [];
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async (id, opts) => {
          calls.push({ roundId: id, opts });
          return metricsFixture(0.8, { q1: 0.9 }, { k: 5 });
        },
      }),
    );

    const code = await h.run([
      "baseline",
      "save",
      "r1",
      "--k",
      "5",
      "--gain",
      "linear",
      "--weight",
      "none",
      "--relevance-threshold",
      "3",
      "-o",
      join(h.cwd, "b.json"),
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual([
      {
        roundId: "r1",
        opts: {
          k: [5],
          perQuery: true,
          gain: "linear",
          weight: "none",
          relevanceThreshold: 3,
        },
      },
    ]);
  });

  it("resolves a relative -o path against cwd", async () => {
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async () => metricsFixture(),
      }),
    );

    const code = await h.run(["baseline", "save", "r1", "-o", "nested/b.json"]);

    expect(code).toBe(EXIT_USAGE);
    expect(existsSync(join(h.cwd, "nested/b.json"))).toBe(false);
    expect(h.err.join("")).toContain("nested/b.json");
  });

  it("refuses a non-done round and points at round wait", async () => {
    const h = harness(fakeClient({ get: async () => round("r1", "rating") }));

    const code = await h.run(["baseline", "save", "r1", "-o", "-"]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("qj round wait");
  });

  it("fails loudly when metrics lack per_query", async () => {
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async () => metricsFixture(0.8, {}, { includePerQuery: false }),
      }),
    );

    const code = await h.run(["baseline", "save", "r1", "-o", "-"]);

    expect(code).toBe(EXIT_RUNTIME);
    const error = h.err.join("");
    expect(error).toContain("per_query");
    expect(error).toContain("2.5.0");
  });

  it("fails loudly when a per-query row lacks the requested k", async () => {
    const h = harness(
      fakeClient({
        get: async (id) => round(id, "done"),
        metrics: async () =>
          metricsFixture(0.8, { q1: 0.9 }, { k: 5 }),
      }),
    );

    const code = await h.run([
      "baseline",
      "save",
      "r1",
      "--k",
      "10",
      "-o",
      "-",
    ]);

    expect(code).toBe(EXIT_RUNTIME);
    expect(h.err.join("")).toContain("k=10");
  });

  it("requires -o", async () => {
    const h = harness(fakeClient({ get: async (id) => round(id, "done") }));

    const code = await h.run(["baseline", "save", "r1"]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("-o");
  });
});
