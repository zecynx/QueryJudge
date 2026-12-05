/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type DrizzleDb } from "../src/db/client";
import {
  llmCalibrationRuns,
  llmConfigs,
  projects,
  tenants,
} from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";
import type { CascadeRouting } from "@queryjudge/core/llm/enqueue";
import {
  decideCascadeRouting,
  getConfidenceGatePassed,
  hashToUnitInterval,
} from "@queryjudge/core/llm/routing";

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

const QUIET_ROUTING: CascadeRouting = {
  confidence_threshold: 0.8,
  audit_ratio: 0,
  confidence_trigger: true,
  new_category_ratio: 0,
  slice_categories: [],
};

function routingArgs(
  overrides: Partial<Parameters<typeof decideCascadeRouting>[0]> = {},
): Parameters<typeof decideCascadeRouting>[0] {
  return {
    pairId: "pair-1",
    roundId: "round-1",
    confidence: 0.95,
    routing: { ...QUIET_ROUTING },
    confidenceGatePassed: false,
    category: "kitchen",
    knownCategories: new Set(["kitchen"]),
    ...overrides,
  };
}

describe("hashToUnitInterval", () => {
  it("maps the first four SHA-256 bytes as a big-endian uint32", async () => {
    // Independently derived: SHA-256("pair-1|round-1") starts with 913aa17e.
    await expect(hashToUnitInterval("pair-1|round-1")).resolves.toBe(
      0.5673008854500949,
    );
  });

  it("is deterministic and stays in [0, 1)", async () => {
    for (const input of ["", "alpha|beta", "pair-2|round-1"]) {
      const first = await hashToUnitInterval(input);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(first).toBeLessThan(1);
      await expect(hashToUnitInterval(input)).resolves.toBe(first);
    }
  });

  it("produces different streams for audit and new-category salts", async () => {
    const audit = await hashToUnitInterval("pair-1|round-1");
    const newCategory = await hashToUnitInterval("pair-1|round-1|newcat");
    expect(newCategory).toBe(0.28562951809726655);
    expect(newCategory).not.toBe(audit);
  });
});

describe("decideCascadeRouting", () => {
  it("finalizes a high-confidence vote when no trigger hits", async () => {
    await expect(
      decideCascadeRouting(
        routingArgs({
          confidenceGatePassed: true,
          routing: { ...QUIET_ROUTING, confidence_trigger: true },
        }),
      ),
    ).resolves.toEqual({ decision: "finalize_single", triggers: [] });
  });

  it("escalates low confidence only when the calibration gate passes", async () => {
    await expect(
      decideCascadeRouting(routingArgs({ confidence: 0.4, confidenceGatePassed: true })),
    ).resolves.toEqual({ decision: "escalate", triggers: ["confidence"] });

    await expect(
      decideCascadeRouting(routingArgs({ confidence: 0.4, confidenceGatePassed: false })),
    ).resolves.toEqual({ decision: "finalize_single", triggers: [] });
  });

  it("does not trigger on missing confidence, the exact threshold, or a disabled trigger", async () => {
    for (const overrides of [
      { confidence: null, confidenceGatePassed: true },
      { confidence: 0.8, confidenceGatePassed: true },
      {
        confidence: 0.4,
        confidenceGatePassed: true,
        routing: { ...QUIET_ROUTING, confidence_trigger: false },
      },
    ]) {
      await expect(
        decideCascadeRouting(routingArgs(overrides)),
      ).resolves.toEqual({ decision: "finalize_single", triggers: [] });
    }
  });

  it("always escalates an explicitly marked slice category", async () => {
    await expect(
      decideCascadeRouting(
        routingArgs({
          routing: { ...QUIET_ROUTING, slice_categories: ["kitchen"] },
        }),
      ),
    ).resolves.toEqual({ decision: "escalate", triggers: ["slice"] });
  });

  it("honors new-category ratios of one and zero", async () => {
    const newCategory = {
      category: "appliances",
      knownCategories: new Set(["kitchen"]),
    };
    await expect(
      decideCascadeRouting(
        routingArgs({
          ...newCategory,
          routing: { ...QUIET_ROUTING, new_category_ratio: 1 },
        }),
      ),
    ).resolves.toEqual({ decision: "escalate", triggers: ["slice"] });
    await expect(
      decideCascadeRouting(
        routingArgs({
          ...newCategory,
          routing: { ...QUIET_ROUTING, new_category_ratio: 0 },
        }),
      ),
    ).resolves.toEqual({ decision: "finalize_single", triggers: [] });
  });

  it("uses the separately salted deterministic sample for intermediate new-category ratios", async () => {
    // The independent new-category fixture is 0.28562951809726655.
    const args = routingArgs({
      category: "appliances",
      knownCategories: new Set(["kitchen"]),
      routing: { ...QUIET_ROUTING, new_category_ratio: 0.3 },
    });
    await expect(decideCascadeRouting(args)).resolves.toEqual({
      decision: "escalate",
      triggers: ["slice"],
    });
    await expect(decideCascadeRouting(args)).resolves.toEqual({
      decision: "escalate",
      triggers: ["slice"],
    });
    await expect(
      decideCascadeRouting(
        routingArgs({
          ...args,
          routing: { ...QUIET_ROUTING, new_category_ratio: 0.28 },
        }),
      ),
    ).resolves.toEqual({ decision: "finalize_single", triggers: [] });
  });

  it("escalates an audit hit using the independent audit sample", async () => {
    // The independent audit fixture is 0.5673008854500949.
    await expect(
      decideCascadeRouting(
        routingArgs({ routing: { ...QUIET_ROUTING, audit_ratio: 0.6 } }),
      ),
    ).resolves.toEqual({ decision: "escalate", triggers: ["audit"] });
  });

  it("records every independently hit trigger in contract order", async () => {
    await expect(
      decideCascadeRouting(
        routingArgs({
          confidence: 0.2,
          confidenceGatePassed: true,
          category: "appliances",
          knownCategories: new Set(["kitchen"]),
          routing: {
            ...QUIET_ROUTING,
            audit_ratio: 1,
            new_category_ratio: 1,
          },
        }),
      ),
    ).resolves.toEqual({
      decision: "escalate",
      triggers: ["confidence", "slice", "audit"],
    });
  });
});

let db: DrizzleDb;

async function seedGateConfig() {
  const tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Routing Tenant" });
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, tenantId, name: "Routing Project" });
  const config = {
    id: crypto.randomUUID(),
    model: "model-a",
    promptVersion: 2,
  };
  await db.insert(llmConfigs).values({
    id: config.id,
    projectId,
    name: "Routing Config",
    provider: "workers_ai",
    model: config.model,
    promptVersion: config.promptVersion,
    promptTemplate: "template",
  });
  return { projectId, config };
}

async function seedRun(
  projectId: string,
  configId: string,
  overrides: Partial<typeof llmCalibrationRuns.$inferInsert> = {},
) {
  await db.insert(llmCalibrationRuns).values({
    id: crypto.randomUUID(),
    projectId,
    llmConfigId: configId,
    status: "done",
    promptVersion: 2,
    model: "model-a",
    confidenceGate: 1,
    ...overrides,
  });
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as Env);
});

describe("getConfidenceGatePassed", () => {
  it("returns false without a calibration run", async () => {
    const { config } = await seedGateConfig();
    await expect(getConfidenceGatePassed(db, config)).resolves.toBe(false);
  });

  it("returns true for a matching done run whose gate passed", async () => {
    const { projectId, config } = await seedGateConfig();
    await seedRun(projectId, config.id);
    await expect(getConfidenceGatePassed(db, config)).resolves.toBe(true);
  });

  it("rejects a run for a different model", async () => {
    const { projectId, config } = await seedGateConfig();
    await seedRun(projectId, config.id, { model: "model-b" });
    await expect(getConfidenceGatePassed(db, config)).resolves.toBe(false);
  });

  it("rejects a run for a different prompt version", async () => {
    const { projectId, config } = await seedGateConfig();
    await seedRun(projectId, config.id, { promptVersion: 1 });
    await expect(getConfidenceGatePassed(db, config)).resolves.toBe(false);
  });

  it("uses the latest matching done run rather than any historical pass", async () => {
    const { projectId, config } = await seedGateConfig();
    await seedRun(projectId, config.id, {
      confidenceGate: 1,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    await seedRun(projectId, config.id, {
      confidenceGate: 0,
      createdAt: new Date("2026-01-02T00:00:00Z"),
    });
    await expect(getConfidenceGatePassed(db, config)).resolves.toBe(false);
  });
});
