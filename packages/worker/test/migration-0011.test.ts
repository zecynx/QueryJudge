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
  tenant: "tenant-0011",
  user: "user-0011",
  project: "project-0011",
  query: "query-0011",
  round: "round-0011",
  pendingSnapshot: "snapshot-pending-0011",
  invalidatedSnapshot: "snapshot-invalidated-0011",
  finalizedSnapshot: "snapshot-finalized-0011",
  pendingPair: "pair-pending-0011",
  invalidatedPair: "pair-invalidated-0011",
  finalizedPair: "pair-finalized-0011",
};
const CREATED_AT = 1_700_000_000;

let upgradeMigrations: D1Migration[];

beforeAll(async () => {
  const pre0011 = env.TEST_MIGRATIONS.filter(
    (migration) => Number.parseInt(migration.name.slice(0, 4), 10) < 11,
  );
  upgradeMigrations = env.TEST_MIGRATIONS.filter((migration) =>
    /^(0011|0012)_/.test(migration.name),
  );
  expect(pre0011.map((migration) => migration.name.slice(0, 4))).toEqual([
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
  ]);
  expect(upgradeMigrations).toHaveLength(2);
  await applyD1Migrations(env.DB, pre0011);

  const run = (sql: string, ...binds: (string | number)[]) =>
    env.DB.prepare(sql).bind(...binds).run();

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
    "legacy-0011@example.com",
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
    "legacy-hash-0011",
    CREATED_AT,
  );
  await run(
    "INSERT INTO eval_rounds (id, project_id, name, status, config, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    IDS.round,
    IDS.project,
    "Legacy Round",
    "arbitration",
    "{}",
    CREATED_AT,
  );

  for (const [snapshotId, pairId, productId, status] of [
    [IDS.pendingSnapshot, IDS.pendingPair, "p-pending", "arbitration"],
    [
      IDS.invalidatedSnapshot,
      IDS.invalidatedPair,
      "p-invalidated",
      "invalidated",
    ],
    [IDS.finalizedSnapshot, IDS.finalizedPair, "p-finalized", "finalized"],
  ] as const) {
    await run(
      "INSERT INTO product_snapshots (id, project_id, product_id, title, fingerprint, round_id, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      snapshotId,
      IDS.project,
      productId,
      "Legacy Title",
      `fp-${productId}`,
      IDS.round,
      CREATED_AT,
    );
    await run(
      "INSERT INTO pairs (id, round_id, query_id, product_id, snapshot_id, rank, status, reuse_flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      pairId,
      IDS.round,
      IDS.query,
      productId,
      snapshotId,
      1,
      status,
      0,
    );
  }

  // A pre-M8 pair whose first ruling was overturned by resampling is waiting
  // for another ruling. Its old arbitration must become historical on upgrade.
  await run(
    "INSERT INTO arbitrations (id, pair_id, arbitrator_id, grade, reason, overruled_assignment_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    "arbitration-pending-old",
    IDS.pendingPair,
    IDS.user,
    2,
    "first ruling",
    "[]",
    CREATED_AT + 1,
  );

  // A non-finalized pair outside the arbitration queue also has no current
  // ruling. Its historical row must be closed by the upgrade too.
  await run(
    "INSERT INTO arbitrations (id, pair_id, arbitrator_id, grade, reason, overruled_assignment_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    "arbitration-invalidated-old",
    IDS.invalidatedPair,
    IDS.user,
    2,
    "historical ruling",
    "[]",
    CREATED_AT + 1,
  );

  // A finalized pair keeps the existing latest-ruling-wins backfill.
  for (const [id, createdAt] of [
    ["arbitration-finalized-old", CREATED_AT + 1],
    ["arbitration-finalized-latest", CREATED_AT + 2],
  ] as const) {
    await run(
      "INSERT INTO arbitrations (id, pair_id, arbitrator_id, grade, reason, overruled_assignment_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      IDS.finalizedPair,
      IDS.user,
      3,
      "final ruling",
      "[]",
      createdAt,
    );
  }
});

describe("migration 0011 (active arbitrations upgrade)", () => {
  it("closes historical rulings for pairs awaiting re-arbitration", async () => {
    await applyD1Migrations(env.DB, upgradeMigrations);

    const pendingRows = await env.DB.prepare(
      "SELECT id, active FROM arbitrations WHERE pair_id = ?",
    )
      .bind(IDS.pendingPair)
      .all();
    expect(pendingRows.results).toEqual([
      { id: "arbitration-pending-old", active: 0 },
    ]);

    const invalidatedRows = await env.DB.prepare(
      "SELECT id, active FROM arbitrations WHERE pair_id = ?",
    )
      .bind(IDS.invalidatedPair)
      .all();
    expect(invalidatedRows.results).toEqual([
      { id: "arbitration-invalidated-old", active: 0 },
    ]);

    const finalizedRows = await env.DB.prepare(
      "SELECT id, active FROM arbitrations WHERE pair_id = ? ORDER BY created_at, id",
    )
      .bind(IDS.finalizedPair)
      .all();
    expect(finalizedRows.results).toEqual([
      { id: "arbitration-finalized-old", active: 0 },
      { id: "arbitration-finalized-latest", active: 1 },
    ]);

    // This is the write performed by a fresh arbitration submission. Before
    // the cleanup, the old active row makes it hit the partial unique index.
    await expect(
      env.DB.prepare(
        "INSERT INTO arbitrations (id, pair_id, arbitrator_id, grade, reason, overruled_assignment_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(
          "arbitration-pending-new",
          IDS.pendingPair,
          IDS.user,
          3,
          "re-arbitration",
          "[]",
          CREATED_AT + 3,
        )
        .run(),
    ).resolves.toMatchObject({ success: true });

    const active = await env.DB.prepare(
      "SELECT id FROM arbitrations WHERE pair_id = ? AND active = 1",
    )
      .bind(IDS.pendingPair)
      .all();
    expect(active.results).toEqual([{ id: "arbitration-pending-new" }]);
  });
});
