/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { apiTokens, tenants, users } from "@queryjudge/core/db/schema";
import type { Env } from "../src/env";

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

let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  db = createDb(env as unknown as Env);
});

async function seedScope() {
  const tenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: tenantId, name: "Token Tenant" });
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email: `${userId}@example.com`,
    name: "Token Owner",
    passwordHash: "hash",
  });
  return { tenantId, userId };
}

describe("api tokens schema", () => {
  it("inserts a token and reads its fields back, with nullable timestamps defaulting to null", async () => {
    const { tenantId, userId } = await seedScope();
    const tokenId = crypto.randomUUID();
    const tokenHash = `hash-${tokenId}`;

    await db.insert(apiTokens).values({
      id: tokenId,
      tenantId,
      userId,
      name: "CI token",
      tokenHash,
      prefix: "qj_abc123",
    });

    const rows = await db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.id, tokenId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: tokenId,
      tenantId,
      userId,
      name: "CI token",
      tokenHash,
      prefix: "qj_abc123",
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(rows[0].createdAt).toBeInstanceOf(Date);
  });

  it("enforces unique token_hash", async () => {
    const { tenantId, userId } = await seedScope();
    const tokenHash = `hash-unique-${crypto.randomUUID()}`;
    const base = {
      tenantId,
      userId,
      name: "First",
      tokenHash,
      prefix: "qj_dup",
    };

    await db.insert(apiTokens).values({ id: crypto.randomUUID(), ...base });
    // drizzle wraps driver failures in DrizzleQueryError; the SQLite
    // constraint message lives on `cause`, so unwrap it before matching.
    const insertDuplicate = () =>
      db
        .insert(apiTokens)
        .values({ id: crypto.randomUUID(), ...base })
        .catch((err) => {
          throw err.cause ?? err;
        });
    await expect(insertDuplicate()).rejects.toThrow(/UNIQUE constraint failed/);
  });
});
