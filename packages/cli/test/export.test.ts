import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  MetricsOptions,
  QueryJudgeClient,
  RoundMetrics,
} from "@queryjudge/api-client";
import { describe, expect, it } from "vitest";
import {
  EXIT_OK,
  EXIT_RUNTIME,
  EXIT_USAGE,
  main,
  type CliDeps,
} from "../src/main";

function metricsFixture(overrides: Partial<RoundMetrics> = {}): RoundMetrics {
  return {
    round_id: "r1",
    status: "done",
    graded_pairs: 3,
    total_pairs: 3,
    ks: [10],
    gain: "exp",
    weight: "frequency",
    relevance_threshold: 1,
    overall: { ndcg: { "10": 0.8 }, precision: {}, mrr: {} },
    by_category: {},
    by_query_type: {},
    coverage: {},
    per_query: [
      { query_id: "q1", query_text: "red shoes", ndcg: { "10": 0.9 } },
    ],
    ...overrides,
  };
}

interface FakeClient {
  metrics?: (roundId: string, opts?: MetricsOptions) => Promise<RoundMetrics>;
  performanceGet?: (projectId: string) => Promise<unknown>;
  labelsCsv?: (projectId: string) => Promise<Uint8Array>;
  performanceCsv?: (projectId: string) => Promise<Uint8Array>;
  projectArchive?: (projectId: string) => Promise<Uint8Array>;
}

/** Builds a client with only the export-facing resources stubbed. */
function fakeClient(overrides: FakeClient): QueryJudgeClient {
  const unexpected = (name: string) => async () => {
    throw new Error(`unexpected ${name} call`);
  };
  return {
    rounds: {
      metrics: overrides.metrics ?? unexpected("rounds.metrics"),
    },
    performance: {
      get: overrides.performanceGet ?? unexpected("performance.get"),
    },
    exports: {
      labelsCsv: overrides.labelsCsv ?? unexpected("exports.labelsCsv"),
      performanceCsv: overrides.performanceCsv ?? unexpected("exports.performanceCsv"),
      projectArchive: overrides.projectArchive ?? unexpected("exports.projectArchive"),
    },
  } as unknown as QueryJudgeClient;
}

function harness(client: QueryJudgeClient, options: { cwd?: string } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const bytes: Uint8Array[] = [];
  const cwd = options.cwd ?? mkdtempSync(join(tmpdir(), "qj-export-"));
  const deps: Partial<CliDeps> = {
    env: {},
    home: mkdtempSync(join(tmpdir(), "qj-export-")),
    cwd,
    stdout: (text) => out.push(text),
    stdoutBytes: (chunk) => bytes.push(chunk),
    stderr: (text) => err.push(text),
    client,
  };
  return {
    run: (argv: string[]) => main(argv, deps),
    out,
    err,
    bytes,
    cwd,
  };
}

function tempFile(name: string): string {
  return join(mkdtempSync(join(tmpdir(), "qj-export-")), name);
}

describe("export labels", () => {
  it("writes labels.csv bytes unchanged, including the BOM", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62, 0x0a]);
    const out = tempFile("labels.csv");
    const h = harness(fakeClient({ labelsCsv: async () => bytes }));

    const code = await h.run(["export", "labels", "--project", "p1", "-o", out]);

    expect(code).toBe(EXIT_OK);
    expect(new Uint8Array(readFileSync(out))).toEqual(bytes);
  });

  it("writes labels.csv in the working directory by default", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62, 0x0a]);
    const h = harness(fakeClient({ labelsCsv: async () => bytes }));

    const code = await h.run(["export", "labels", "--project", "p1"]);

    expect(code).toBe(EXIT_OK);
    expect(new Uint8Array(readFileSync(join(h.cwd, "labels.csv")))).toEqual(
      bytes,
    );
  });

  it("resolves a relative -o path against cwd", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
    const h = harness(fakeClient({ labelsCsv: async () => bytes }));
    mkdirSync(join(h.cwd, "nested"));

    const code = await h.run([
      "export",
      "labels",
      "--project",
      "p1",
      "-o",
      "nested/labels.csv",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(
      new Uint8Array(readFileSync(join(h.cwd, "nested", "labels.csv"))),
    ).toEqual(bytes);
  });

  it("streams labels bytes to stdout with -o -", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62, 0x0a]);
    const h = harness(fakeClient({ labelsCsv: async () => bytes }));

    const code = await h.run(["export", "labels", "--project", "p1", "-o", "-"]);

    expect(code).toBe(EXIT_OK);
    expect(h.bytes).toHaveLength(1);
    expect(h.bytes[0]).toEqual(bytes);
  });
});

describe("export metrics", () => {
  it("formats metrics csv as header, per-query rows, then OVERALL", async () => {
    const calls: Array<{ roundId: string; opts?: MetricsOptions }> = [];
    const client = fakeClient({
      metrics: async (roundId, opts) => {
        calls.push({ roundId, opts });
        return metricsFixture();
      },
    });
    const h = harness(client);

    const code = await h.run([
      "export",
      "metrics",
      "r1",
      "--format",
      "csv",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual([{ roundId: "r1", opts: { k: [10], perQuery: true } }]);
    expect(h.out.join("")).toBe(
      "query_id,query_text,ndcg_at_k\n" +
        "q1,red shoes,0.900\n" +
        "OVERALL,,0.800\n",
    );
  });

  it("quotes unsafe query text and prefixes formula cells", async () => {
    const client = fakeClient({
      metrics: async () =>
        metricsFixture({
          per_query: [
            {
              query_id: "q1",
              query_text: '=HYPERLINK("x","y"), z',
              ndcg: { "10": 0.5 },
            },
          ],
          overall: { ndcg: { "10": null }, precision: {}, mrr: {} },
        }),
    });
    const h = harness(client);

    const code = await h.run(["export", "metrics", "r1", "--format", "csv"]);

    expect(code).toBe(EXIT_OK);
    expect(h.out.join("")).toBe(
      "query_id,query_text,ndcg_at_k\n" +
        'q1,"\'=HYPERLINK(""x"",""y""), z",0.500\n' +
        "OVERALL,,\n",
    );
  });

  it("uses a single --k for the request and CSV column", async () => {
    const calls: Array<{ roundId: string; opts?: MetricsOptions }> = [];
    const client = fakeClient({
      metrics: async (roundId, opts) => {
        calls.push({ roundId, opts });
        return metricsFixture({
          overall: { ndcg: { "5": 0.7 }, precision: {}, mrr: {} },
          per_query: [
            { query_id: "q1", query_text: "red shoes", ndcg: { "5": 0.75 } },
          ],
        });
      },
    });
    const h = harness(client);

    const code = await h.run([
      "export",
      "metrics",
      "r1",
      "--k",
      "5",
      "--format",
      "csv",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual([{ roundId: "r1", opts: { k: [5], perQuery: true } }]);
    expect(h.out.join("")).toBe(
      "query_id,query_text,ndcg_at_k\n" +
        "q1,red shoes,0.750\n" +
        "OVERALL,,0.700\n",
    );
  });

  it("accepts only a single --k for metrics export", async () => {
    const h = harness(fakeClient({}));

    const code = await h.run([
      "export",
      "metrics",
      "r1",
      "--k",
      "5,10",
      "--format",
      "csv",
    ]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("--k");
  });

  it("prints the API response as JSON by default", async () => {
    const metrics = metricsFixture();
    const h = harness(fakeClient({ metrics: async () => metrics }));

    const code = await h.run(["export", "metrics", "r1"]);

    expect(code).toBe(EXIT_OK);
    expect(JSON.parse(h.out.join(""))).toEqual(metrics);
  });

  it("passes JSON through without requiring per_query", async () => {
    const metrics = metricsFixture();
    delete metrics.per_query;
    const h = harness(fakeClient({ metrics: async () => metrics }));

    const code = await h.run(["export", "metrics", "r1"]);

    expect(code).toBe(EXIT_OK);
    expect(JSON.parse(h.out.join(""))).toEqual(metrics);
  });

  it("fails csv export when the server omitted per_query", async () => {
    const metrics = metricsFixture();
    delete metrics.per_query;
    const h = harness(fakeClient({ metrics: async () => metrics }));

    const code = await h.run(["export", "metrics", "r1", "--format", "csv"]);

    expect(code).toBe(EXIT_RUNTIME);
    const error = h.err.join("");
    expect(error).toContain("per_query");
    expect(error).toContain("2.5.0");
    expect(error).toContain("QUERYJUDGE_API_PREFIX=/api");
    expect(h.out.join("")).toBe("");
  });

  it("fails csv export naming a per-query row without the requested k", async () => {
    const h = harness(
      fakeClient({
        metrics: async () =>
          metricsFixture({
            overall: { ndcg: { "5": 0.8 }, precision: {}, mrr: {} },
            per_query: [
              { query_id: "q1", query_text: "red shoes", ndcg: { "10": 0.9 } },
            ],
          }),
      }),
    );

    const code = await h.run([
      "export",
      "metrics",
      "r1",
      "--k",
      "5",
      "--format",
      "csv",
    ]);

    expect(code).toBe(EXIT_RUNTIME);
    const error = h.err.join("");
    expect(error).toContain("k=5");
    expect(error).toContain("2.5.0");
    expect(h.out.join("")).toBe("");
  });

  it("writes metrics to a file atomically and reports write failures with exit 2", async () => {
    const out = tempFile("metrics.json");
    const ok = harness(
      fakeClient({ metrics: async () => metricsFixture() }),
    );
    expect(
      await ok.run(["export", "metrics", "r1", "-o", out]),
    ).toBe(EXIT_OK);
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(metricsFixture());

    const missing = join(
      tmpdir(),
      `qj-missing-${Date.now()}`,
      "metrics.json",
    );
    const bad = harness(
      fakeClient({ metrics: async () => metricsFixture() }),
    );
    const code = await bad.run(["export", "metrics", "r1", "-o", missing]);
    expect(code).toBe(EXIT_USAGE);
    expect(existsSync(missing)).toBe(false);
  });

  it("removes its temp file when the rename fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-export-"));
    const target = join(dir, "metrics.json");
    mkdirSync(target); // rename onto a directory fails
    const h = harness(
      fakeClient({ metrics: async () => metricsFixture() }),
      { cwd: dir },
    );

    const code = await h.run(["export", "metrics", "r1", "-o", target]);

    expect(code).toBe(EXIT_USAGE);
    expect(statSync(target).isDirectory()).toBe(true);
    expect(readdirSync(dir)).toEqual(["metrics.json"]);
  });

  it("trims the positional round id before the API call", async () => {
    const calls: string[] = [];
    const client = fakeClient({
      metrics: async (roundId) => {
        calls.push(roundId);
        return metricsFixture();
      },
    });
    const h = harness(client);

    const code = await h.run(["export", "metrics", "  r1  ", "--format", "csv"]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["r1"]);
  });
});

describe("export performance", () => {
  it("streams performance CSV bytes through exports.performanceCsv", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x52, 0x0a]);
    const calls: string[] = [];
    const client = fakeClient({
      performanceCsv: async (projectId) => {
        calls.push(projectId);
        return bytes;
      },
    });
    const h = harness(client);

    const code = await h.run([
      "export",
      "performance",
      "--project",
      "p1",
      "--format",
      "csv",
      "-o",
      "-",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["p1"]);
    expect(h.bytes).toHaveLength(1);
    expect(h.bytes[0]).toEqual(bytes);
  });

  it("prints the JSON report from performance.get", async () => {
    const report = { project_id: "p1", raters: [] };
    const calls: string[] = [];
    const client = fakeClient({
      performanceGet: async (projectId) => {
        calls.push(projectId);
        return report;
      },
    });
    const h = harness(client);

    const code = await h.run(["export", "performance", "--project", "p1"]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["p1"]);
    expect(JSON.parse(h.out.join(""))).toEqual(report);
  });

  it("rejects an unknown --format", async () => {
    const h = harness(fakeClient({}));

    const code = await h.run([
      "export",
      "performance",
      "--project",
      "p1",
      "--format",
      "yaml",
    ]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("--format");
  });
});

describe("export project", () => {
  it("writes binary project archives to stdout with -o -", async () => {
    const bytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
    const calls: string[] = [];
    const client = fakeClient({
      projectArchive: async (projectId) => {
        calls.push(projectId);
        return bytes;
      },
    });
    const h = harness(client);

    const code = await h.run(["export", "project", "p1", "-o", "-"]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["p1"]);
    expect(h.bytes).toHaveLength(1);
    expect(h.bytes[0]).toEqual(bytes);
  });

  it("writes the archive to a file", async () => {
    const bytes = new Uint8Array([0x1f, 0x8b, 0x43]);
    const out = tempFile("export.tar.gz");
    const h = harness(fakeClient({ projectArchive: async () => bytes }));

    const code = await h.run(["export", "project", "p1", "-o", out]);

    expect(code).toBe(EXIT_OK);
    expect(new Uint8Array(readFileSync(out))).toEqual(bytes);
  });

  it("writes export.tar.gz in the working directory by default", async () => {
    const bytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
    const h = harness(fakeClient({ projectArchive: async () => bytes }));

    const code = await h.run(["export", "project", "p1"]);

    expect(code).toBe(EXIT_OK);
    expect(
      new Uint8Array(readFileSync(join(h.cwd, "export.tar.gz"))),
    ).toEqual(bytes);
  });

  it("trims the positional project id before the API call", async () => {
    const bytes = new Uint8Array([0x1f, 0x8b]);
    const calls: string[] = [];
    const client = fakeClient({
      projectArchive: async (projectId) => {
        calls.push(projectId);
        return bytes;
      },
    });
    const h = harness(client);

    const code = await h.run(["export", "project", "  p1  ", "-o", "-"]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["p1"]);
  });
});

describe("export argument validation", () => {
  it("rejects an unknown export subcommand", async () => {
    const h = harness(fakeClient({}));
    const code = await h.run(["export", "nope"]);
    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("nope");
  });

  it("reports a missing subcommand before config resolution", async () => {
    const err: string[] = [];
    const code = await main(["export"], {
      env: {},
      home: "/nonexistent/qj-cli-test",
      stdout: () => {},
      stderr: (text) => err.push(text),
    });
    expect(code).toBe(EXIT_USAGE);
    expect(err.join("")).toContain("export 需要子命令");
  });

  it("requires --project for labels and performance", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["export", "labels", "-o", "-"])).toBe(EXIT_USAGE);
    expect(await h.run(["export", "performance"])).toBe(EXIT_USAGE);
  });
});
