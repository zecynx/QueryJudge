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

// Regression test for migration 0005 (assignments rebuild + QC tables).
// Unlike the other suites (which apply 0000–0005 up front), this file
// applies only 0000–0004, seeds a fully populated assignment and a
// judgment referencing it under the old schema, then applies 0005 and
// asserts every pre-existing value survives verbatim, golden_task_id is
// NULL (not a bogus migrated literal), and the judgment is restored.

const IDS = {
  tenant: "00000000-0000-4000-8000-000000000001",
  user: "00000000-0000-4000-8000-000000000002",
  project: "00000000-0000-4000-8000-000000000003",
  query: "00000000-0000-4000-8000-000000000004",
  round: "00000000-0000-4000-8000-000000000005",
  snapshot: "00000000-0000-4000-8000-000000000006",
  pair: "00000000-0000-4000-8000-000000000007",
  assignment: "00000000-0000-4000-8000-000000000008",
  judgment: "00000000-0000-4000-8000-000000000009",
};

const TS = {
  created: 1_700_000_000,
  assigned: 1_700_000_100,
  submitted: 1_700_000_200,
  judged: 1_700_000_300,
};

let migration0005: D1Migration[];

beforeAll(async () => {
  const pre0005 = env.TEST_MIGRATIONS.filter(
    (m) => Number.parseInt(m.name.slice(0, 4), 10) < 5,
  );
  migration0005 = env.TEST_MIGRATIONS.filter((m) =>
    m.name.startsWith("0005_"),
  );
  expect(pre0005.map((m) => m.name.slice(0, 4))).toEqual([
    "0000",
    "0001",
    "0002",
    "0003",
    "0004",
  ]);
  expect(migration0005).toHaveLength(1);

  // 1. Bring the database to the pre-0005 state only.
  await applyD1Migrations(env.DB, pre0005);

  // 2. Seed a full chain with raw SQL (the old schema has no
  //    golden_task_id column, so drizzle inserts are not an option).
  const run = (sql: string, ...binds: (string | number)[]) =>
    env.DB.prepare(sql)
      .bind(...binds)
      .run();

  await run(
    "INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)",
    IDS.tenant,
    "Legacy Tenant",
    TS.created,
  );
  await run(
    "INSERT INTO users (id, tenant_id, email, name, password_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    IDS.user,
    IDS.tenant,
    "legacy@example.com",
    "Legacy User",
    "hash",
    "active",
    TS.created,
  );
  await run(
    "INSERT INTO projects (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)",
    IDS.project,
    IDS.tenant,
    "Legacy Project",
    TS.created,
  );
  await run(
    "INSERT INTO queries (id, project_id, text, hash, created_at) VALUES (?, ?, ?, ?, ?)",
    IDS.query,
    IDS.project,
    "legacy query",
    "legacy-hash",
    TS.created,
  );
  await run(
    "INSERT INTO eval_rounds (id, project_id, name, status, config, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    IDS.round,
    IDS.project,
    "Legacy Round",
    "active",
    "{}",
    TS.created,
  );
  await run(
    "INSERT INTO product_snapshots (id, project_id, product_id, title, fingerprint, round_id, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    IDS.snapshot,
    IDS.project,
    "p-legacy",
    "Legacy Title",
    "fp-legacy",
    IDS.round,
    TS.created,
  );
  await run(
    "INSERT INTO pairs (id, round_id, query_id, product_id, snapshot_id, rank, status, reuse_flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    IDS.pair,
    IDS.round,
    IDS.query,
    "p-legacy",
    IDS.snapshot,
    1,
    "pending",
    0,
  );

  // A fully populated assignment: all 8 pre-0005 columns set explicitly.
  await run(
    "INSERT INTO assignments (id, pair_id, user_id, kind, seq, status, assigned_at, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    IDS.assignment,
    IDS.pair,
    IDS.user,
    "initial",
    3,
    "submitted",
    TS.assigned,
    TS.submitted,
  );

  // A judgment referencing that assignment: all 8 columns set explicitly.
  await run(
    "INSERT INTO judgments (id, pair_id, assignment_id, source, grade, reason, judge_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    IDS.judgment,
    IDS.pair,
    IDS.assignment,
    "human",
    2,
    "legacy reason",
    IDS.user,
    TS.judged,
  );
});

describe("migration 0005 (assignments rebuild)", () => {
  it("preserves pre-existing assignment and judgment rows verbatim", async () => {
    // 3. Apply 0005 on top of the seeded 0000–0004 database.
    await applyD1Migrations(env.DB, migration0005);

    // 4. Every old column value is preserved verbatim, and the new
    //    golden_task_id column is NULL — not a bogus migrated literal.
    const assignment = await env.DB.prepare(
      "SELECT id, pair_id, user_id, kind, seq, status, assigned_at, submitted_at, golden_task_id FROM assignments WHERE id = ?",
    )
      .bind(IDS.assignment)
      .first();
    expect(assignment).toEqual({
      id: IDS.assignment,
      pair_id: IDS.pair,
      user_id: IDS.user,
      kind: "initial",
      seq: 3,
      status: "submitted",
      assigned_at: TS.assigned,
      submitted_at: TS.submitted,
      golden_task_id: null,
    });

    // 5. The judgment survives the stash-and-rebuild and still references
    //    the assignment.
    const judgment = await env.DB.prepare(
      "SELECT id, pair_id, assignment_id, source, grade, reason, judge_id, created_at FROM judgments WHERE id = ?",
    )
      .bind(IDS.judgment)
      .first();
    expect(judgment).toEqual({
      id: IDS.judgment,
      pair_id: IDS.pair,
      assignment_id: IDS.assignment,
      source: "human",
      grade: 2,
      reason: "legacy reason",
      judge_id: IDS.user,
      created_at: TS.judged,
    });
  });
});
