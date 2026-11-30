/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SESSIONS: KVNamespace;
      ASSETS: Fetcher;
      MASTER_KEY: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const IDS = {
  tenant: "tenant-0012",
  user: "user-0012",
  project: "project-0012",
  query: "query-0012",
  round: "round-0012",
  snapshot: "snapshot-0012",
  pair: "pair-0012",
  assignment: "assignment-0012",
  keptJudgment: "judgment-b",
  duplicateJudgment: "judgment-a",
  keptRecord: "record-exact-a",
  duplicateRecord: "record-exact-z",
};
const CREATED_AT = 1_700_000_000;
const RESAMPLED_AT = 1_700_000_300;

let migration0012: D1Migration[];

beforeAll(async () => {
  const pre0012 = env.TEST_MIGRATIONS.filter(
    (migration) => Number.parseInt(migration.name.slice(0, 4), 10) < 12,
  );
  migration0012 = env.TEST_MIGRATIONS.filter((migration) =>
    migration.name.startsWith("0012_"),
  );
  expect(pre0012.map((migration) => migration.name.slice(0, 4))).toEqual([
    "0000",
    "0001",
    "0002",
    "0003",
    "0004",
    "0005",
    "0006",
    "0007",
    "0008",
    "0009",
    "0010",
    "0011",
  ]);
  expect(migration0012).toHaveLength(1);
  await applyD1Migrations(env.DB, pre0012);

  const run = (sql: string, ...binds: (string | number)[]) =>
    env.DB.prepare(sql)
      .bind(...binds)
      .run();

  await run(
    "INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)",
    IDS.tenant,
    "Legacy Tenant",
    CREATED_AT,
  );
  await run(
    "INSERT INTO users (id, tenant_id, email, name, password_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    IDS.user,
    IDS.tenant,
    "legacy-0012@example.com",
    "Legacy User",
    "hash",
    "active",
    CREATED_AT,
  );
  await run(
    "INSERT INTO projects (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)",
    IDS.project,
    IDS.tenant,
    "Legacy Project",
    CREATED_AT,
  );
  await run(
    "INSERT INTO queries (id, project_id, text, hash, created_at) VALUES (?, ?, ?, ?, ?)",
    IDS.query,
    IDS.project,
    "legacy query",
    "legacy-hash-0012",
    CREATED_AT,
  );
  await run(
    "INSERT INTO eval_rounds (id, project_id, name, status, config, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    IDS.round,
    IDS.project,
    "Legacy Round",
    "done",
    "{}",
    CREATED_AT,
  );
  await run(
    "INSERT INTO product_snapshots (id, project_id, product_id, title, fingerprint, round_id, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    IDS.snapshot,
    IDS.project,
    "p-legacy",
    "Legacy Title",
    "fp-legacy",
    IDS.round,
    CREATED_AT,
  );
  await run(
    "INSERT INTO pairs (id, round_id, query_id, product_id, snapshot_id, rank, status, reuse_flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    IDS.pair,
    IDS.round,
    IDS.query,
    "p-legacy",
    IDS.snapshot,
    1,
    "done",
    0,
  );
  await run(
    "INSERT INTO assignments (id, pair_id, user_id, kind, seq, status, assigned_at, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    IDS.assignment,
    IDS.pair,
    IDS.user,
    "resample",
    1,
    "submitted",
    CREATED_AT,
    RESAMPLED_AT,
  );

  // Equal timestamps exercise the latest-judgment id tie-break (id DESC).
  for (const [id, grade] of [
    [IDS.duplicateJudgment, 2],
    [IDS.keptJudgment, 3],
  ] as const) {
    await run(
      "INSERT INTO judgments (id, pair_id, assignment_id, source, grade, reason, judge_id, created_at) VALUES (?, ?, ?, 'resample', ?, ?, ?, ?)",
      id,
      IDS.pair,
      IDS.assignment,
      grade,
      "legacy duplicate",
      IDS.user,
      RESAMPLED_AT,
    );
  }
  for (const [id, regrade, overturned, createdAt] of [
    // Same batch/timestamp as the duplicate judgments, but not exact record
    // duplicates: both legacy rows must survive independently of judgments.
    ["record-a", 3, 1, RESAMPLED_AT],
    ["record-z", 2, 0, RESAMPLED_AT],
    // A separate, legitimate re-resample on the same pair must also survive.
    ["record-history", 2, 0, RESAMPLED_AT + 1],
    // Exact crash-retry duplicates collapse to the lowest id.
    [IDS.keptRecord, 3, 1, RESAMPLED_AT + 2],
    [IDS.duplicateRecord, 3, 1, RESAMPLED_AT + 2],
  ] as const) {
    await run(
      "INSERT INTO resample_records (id, round_id, pair_id, original_grade, regrade, overturned, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      IDS.round,
      IDS.pair,
      2,
      regrade,
      overturned,
      createdAt,
    );
  }
});

describe("migration 0012 (resample judgment uniqueness)", () => {
  it("keeps the latest judgment, merges only exact record duplicates, and enforces uniqueness", async () => {
    await applyD1Migrations(env.DB, migration0012);

    const judgments = await env.DB.prepare(
      "SELECT id, grade FROM judgments WHERE assignment_id = ? AND source = 'resample'",
    )
      .bind(IDS.assignment)
      .all();
    expect(judgments.results).toEqual([{ id: IDS.keptJudgment, grade: 3 }]);

    const records = await env.DB.prepare(
      "SELECT id, original_grade, regrade, overturned, created_at FROM resample_records WHERE pair_id = ? ORDER BY id",
    )
      .bind(IDS.pair)
      .all();
    expect(records.results).toEqual([
      {
        id: "record-a",
        original_grade: 2,
        regrade: 3,
        overturned: 1,
        created_at: RESAMPLED_AT,
      },
      {
        id: IDS.keptRecord,
        original_grade: 2,
        regrade: 3,
        overturned: 1,
        created_at: RESAMPLED_AT + 2,
      },
      {
        id: "record-history",
        original_grade: 2,
        regrade: 2,
        overturned: 0,
        created_at: RESAMPLED_AT + 1,
      },
      {
        id: "record-z",
        original_grade: 2,
        regrade: 2,
        overturned: 0,
        created_at: RESAMPLED_AT,
      },
    ]);

    const index = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'judgments_assignment_id_resample_unique'",
    ).first();
    expect(index).toEqual({ name: "judgments_assignment_id_resample_unique" });

    await expect(
      env.DB.prepare(
        "INSERT INTO judgments (id, pair_id, assignment_id, source, grade, judge_id, created_at) VALUES (?, ?, ?, 'resample', ?, ?, ?)",
      )
        .bind(
          "judgment-after-migration",
          IDS.pair,
          IDS.assignment,
          2,
          IDS.user,
          RESAMPLED_AT,
        )
        .run(),
    ).rejects.toThrow();
  });
});
