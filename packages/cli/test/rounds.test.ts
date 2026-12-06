import type {
  CreateRoundBody,
  QueryJudgeClient,
  Round,
  RoundsResource,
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

function round(id: string, status: RoundStatus): Round {
  return {
    id,
    projectId: "p1",
    name: "n",
    status,
    createdAt: "2026-01-01T00:00:00.000Z",
    pairCounts: {},
  };
}

interface FakeRounds {
  create?: (
    projectId: string,
    body: CreateRoundBody,
  ) => Promise<{ round: Round }>;
  start?: (roundId: string) => Promise<{ round: Round }>;
  get?: (roundId: string) => Promise<Round>;
}

/** Builds a client whose only required resources are the round methods. */
function fakeClient(overrides: FakeRounds): QueryJudgeClient {
  const unexpected = (name: string) => async () => {
    throw new Error(`unexpected rounds.${name} call`);
  };
  const rounds = {
    create: overrides.create ?? unexpected("create"),
    start: overrides.start ?? unexpected("start"),
    get: overrides.get ?? unexpected("get"),
  } as unknown as RoundsResource;
  return { rounds } as unknown as QueryJudgeClient;
}

/** Deterministic clock: sleeping advances virtual time. */
function virtualClock() {
  let current = 0;
  const sleeps: number[] = [];
  return {
    now: () => current,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      current += ms;
    },
    advance: (ms: number) => {
      current += ms;
    },
    current: () => current,
    sleeps,
  };
}

function harness(client: QueryJudgeClient) {
  const out: string[] = [];
  const err: string[] = [];
  const clock = virtualClock();
  const deps: Partial<CliDeps> = {
    env: {},
    home: "/nonexistent/qj-cli-test",
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    now: clock.now,
    sleep: clock.sleep,
    client,
  };
  return {
    run: (argv: string[]) => main(argv, deps),
    out,
    err,
    clock,
  };
}

describe("round create", () => {
  it("creates, waits for draft, starts, then waits for done", async () => {
    const calls: string[] = [];
    let started = false;
    const client = fakeClient({
      create: async (projectId, body) => {
        calls.push(`create:${projectId}:${body.name}`);
        return { round: round("r1", "collecting") };
      },
      get: async () => round("r1", started ? "done" : "draft"),
      start: async (id) => {
        started = true;
        calls.push(`start:${id}`);
        return { round: round(id, "rating") };
      },
    });
    const h = harness(client);

    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--search-source",
      "s1",
      "--start",
      "--wait",
      "--timeout",
      "60",
      "--interval",
      "5",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["create:p1:n", "start:r1"]);
    expect(h.out.join("")).toBe("round r1 done\n");
  });

  it("sends optional fields to the create endpoint", async () => {
    let received: CreateRoundBody | undefined;
    const client = fakeClient({
      create: async (_projectId, body) => {
        received = body;
        return { round: round("r1", "draft") };
      },
    });
    const h = harness(client);

    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--query-set",
      "qs1",
      "--top-n",
      "7",
      "--judging",
      '{"mode":"llm","llm_config_ids":["c1"]}',
    ]);

    expect(code).toBe(EXIT_OK);
    expect(received).toEqual({
      name: "n",
      query_set_id: "qs1",
      top_n: 7,
      judging: { mode: "llm", llm_config_ids: ["c1"] },
    });
    expect(h.out.join("")).toBe("round r1 draft\n");
  });

  it("starts a draft round immediately without polling", async () => {
    const calls: string[] = [];
    const client = fakeClient({
      create: async () => ({ round: round("r1", "draft") }),
      get: async () => {
        throw new Error("create --start must not poll a draft round");
      },
      start: async (id) => {
        calls.push(`start:${id}`);
        return { round: round(id, "rating") };
      },
    });
    const h = harness(client);

    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--start",
      "--timeout",
      "60",
      "--interval",
      "5",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["start:r1"]);
    expect(h.out.join("")).toBe("round r1 rating\n");
  });

  it("prints the JSON shape when --json is set", async () => {
    const client = fakeClient({
      create: async () => ({ round: round("r1", "draft") }),
    });
    const h = harness(client);

    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--json",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(JSON.parse(h.out.join(""))).toEqual({
      round_id: "r1",
      status: "draft",
    });
  });

  it("requires --project and --name", async () => {
    const client = fakeClient({});
    const missingProject = harness(client);
    expect(await missingProject.run(["round", "create", "--name", "n"])).toBe(
      EXIT_USAGE,
    );

    const missingName = harness(client);
    expect(await missingName.run(["round", "create", "--project", "p1"])).toBe(
      EXIT_USAGE,
    );
  });

  it("rejects malformed --judging JSON with a usage error", async () => {
    const client = fakeClient({});
    const h = harness(client);

    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--judging",
      "{not json",
    ]);

    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("judging");
  });

  it("does not start when collecting never reaches draft before the deadline", async () => {
    let started = false;
    const client = fakeClient({
      create: async () => ({ round: round("r1", "collecting") }),
      get: async () => round("r1", "collecting"),
      start: async () => {
        started = true;
        return { round: round("r1", "rating") };
      },
    });
    const h = harness(client);

    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--search-source",
      "s1",
      "--start",
      "--timeout",
      "10",
      "--interval",
      "5",
    ]);

    expect(code).toBe(EXIT_RUNTIME);
    expect(started).toBe(false);
    expect(h.err.join("")).toContain("collecting");
  });
});

describe("round start", () => {
  it("starts the round and prints the returned status", async () => {
    const calls: string[] = [];
    const client = fakeClient({
      start: async (id) => {
        calls.push(id);
        return { round: round(id, "arbitrating") };
      },
    });
    const h = harness(client);

    const code = await h.run(["round", "start", "r1"]);

    expect(code).toBe(EXIT_OK);
    expect(calls).toEqual(["r1"]);
    expect(h.out.join("")).toBe("round r1 arbitrating\n");
  });

  it("requires a round id", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["round", "start"])).toBe(EXIT_USAGE);
  });
});

describe("round wait", () => {
  it("returns EXIT_OK immediately when the round is done", async () => {
    const client = fakeClient({ get: async () => round("r1", "done") });
    const h = harness(client);

    const code = await h.run(["round", "wait", "r1"]);

    expect(code).toBe(EXIT_OK);
    expect(h.clock.sleeps).toEqual([]);
    expect(h.out.join("")).toBe("round r1 done\n");
  });

  it("times out with the last observed status and exit 3", async () => {
    const client = fakeClient({ get: async () => round("r1", "rating") });
    const h = harness(client);

    const code = await h.run([
      "round",
      "wait",
      "r1",
      "--timeout",
      "10",
      "--interval",
      "5",
    ]);

    expect(code).toBe(EXIT_RUNTIME);
    expect(h.clock.current()).toBeGreaterThanOrEqual(10_000);
    expect(h.err.join("")).toContain("超时");
    expect(h.err.join("")).toContain("rating");
  });

  it("caps the final sleep to the remaining command budget", async () => {
    const client = fakeClient({ get: async () => round("r1", "rating") });
    const h = harness(client);

    const code = await h.run([
      "round",
      "wait",
      "r1",
      "--timeout",
      "12",
      "--interval",
      "5",
    ]);

    expect(code).toBe(EXIT_RUNTIME);
    expect(h.clock.sleeps).toEqual([5_000, 5_000, 2_000]);
    expect(h.clock.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(12_000);
    expect(h.clock.current()).toBe(12_000);
    expect(h.err.join("")).toContain("rating");
  });

  it("refuses to wait on a draft round and points at round start", async () => {
    const h = harness(fakeClient({ get: async () => round("r1", "draft") }));

    const code = await h.run(["round", "wait", "r1"]);

    expect(code).toBe(EXIT_RUNTIME);
    expect(h.err.join("")).toContain("qj round start r1");
  });

  it("refuses to wait on a collecting round", async () => {
    const h = harness(
      fakeClient({ get: async () => round("r1", "collecting") }),
    );

    const code = await h.run(["round", "wait", "r1"]);

    expect(code).toBe(EXIT_RUNTIME);
    expect(h.err.join("")).toContain("qj round start r1");
  });

  it("polls rating and arbitrating until done", async () => {
    let reads = 0;
    const client = fakeClient({
      get: async () => {
        reads += 1;
        if (reads === 1) {
          return round("r1", "rating");
        }
        if (reads === 2) {
          return round("r1", "arbitrating");
        }
        return round("r1", "done");
      },
    });
    const h = harness(client);

    const code = await h.run([
      "round",
      "wait",
      "r1",
      "--timeout",
      "60",
      "--interval",
      "5",
    ]);

    expect(code).toBe(EXIT_OK);
    expect(h.clock.sleeps).toEqual([5_000, 5_000]);
    expect(h.out.join("")).toBe("round r1 done\n");
  });

  it("shares one deadline between the draft wait and the done wait", async () => {
    let started = false;
    let draftReads = 0;
    let readsAfterStart = 0;
    const client = fakeClient({
      create: async () => ({ round: round("r1", "collecting") }),
      get: async () => {
        if (!started) {
          draftReads += 1;
          return round("r1", draftReads >= 2 ? "draft" : "collecting");
        }
        readsAfterStart += 1;
        return round("r1", "rating");
      },
      start: async () => {
        started = true;
        return { round: round("r1", "rating") };
      },
    });
    const h = harness(client);

    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--search-source",
      "s1",
      "--start",
      "--wait",
      "--timeout",
      "20",
      "--interval",
      "5",
    ]);

    // The draft poll consumes 5s. A fresh budget for the done poll would run to
    // 25s; sharing the original deadline stops at 20s.
    expect(code).toBe(EXIT_RUNTIME);
    expect(h.clock.current()).toBe(20_000);
    expect(readsAfterStart).toBe(4);
  });

  it("requires a round id", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["round", "wait"])).toBe(EXIT_USAGE);
  });
});

describe("round argument validation", () => {
  it("rejects an unknown round subcommand", async () => {
    const h = harness(fakeClient({}));
    const code = await h.run(["round", "nope"]);
    expect(code).toBe(EXIT_USAGE);
    expect(h.err.join("")).toContain("nope");
  });

  it("reports a missing subcommand before config resolution", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(["round"], {
      env: {},
      home: "/nonexistent/qj-cli-test",
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    });
    expect(code).toBe(EXIT_USAGE);
    expect(err.join("")).toContain("round 需要子命令");
  });

  it("rejects non-numeric --top-n", async () => {
    const h = harness(fakeClient({}));
    const code = await h.run([
      "round",
      "create",
      "--project",
      "p1",
      "--name",
      "n",
      "--top-n",
      "many",
    ]);
    expect(code).toBe(EXIT_USAGE);
  });
});
