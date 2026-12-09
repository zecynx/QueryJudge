/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { buildServices } from "../src/adapters/cloudflare/services";
import type { Env } from "../src/env";
import { createApp } from "@queryjudge/core/runtime/app";

declare global {
  namespace Cloudflare {
    interface Env {
      SESSIONS: KVNamespace;
      SEARCH_FETCH?: Queue;
      LLM_ANNOTATE?: Queue;
      MASTER_KEY: string;
    }
  }
}

describe("buildServices", () => {
  it("exposes the platform bindings through ports", () => {
    const services = buildServices(env as unknown as Env);
    expect(services.db).toBeDefined();
    expect(services.sessions).toBe(env.SESSIONS);
  });

  it("maps absent queues to undefined", () => {
    const services = buildServices({
      ...env,
      SEARCH_FETCH: undefined,
      LLM_ANNOTATE: undefined,
    } as unknown as Env);
    expect(services.queues.searchFetch).toBeUndefined();
    expect(services.queues.llmAnnotate).toBeUndefined();
  });

  it("maps config flags and reads the master key from the bindings", () => {
    const services = buildServices({
      ...env,
      DEMO_MODE: "true",
      MASTER_KEY: "sentinel",
    } as unknown as Env);
    expect(services.config.demoMode).toBe(true);
    expect(services.config.masterKey).toBe("sentinel");
  });

  it("produces compatible argon2id hashes", async () => {
    const { passwords } = buildServices(env as unknown as Env);
    const hash = await passwords.hash("correct horse battery staple");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).toContain("m=65536,t=3,p=1");
    expect(await passwords.verify(hash, "correct horse battery staple")).toBe(true);
    expect(await passwords.verify(hash, "wrong")).toBe(false);
  });

  it("uses PBKDF2 in demo mode", async () => {
    const services = buildServices({ ...env, DEMO_MODE: "true" } as unknown as Env);
    const hash = await services.passwords.hash("demo2026");
    expect(hash.startsWith("pbkdf2-sha256$1000$")).toBe(true);
    await expect(services.passwords.verify(hash, "demo2026")).resolves.toBe(true);
    await expect(services.passwords.verify(hash, "wrong")).resolves.toBe(false);
  });

  it("accepts legacy argon2 hashes in demo mode", async () => {
    const strong = buildServices(env as unknown as Env).passwords;
    const legacy = await strong.hash("demo2026");
    const demo = buildServices({
      ...env,
      DEMO_MODE: "true",
    } as unknown as Env).passwords;
    await expect(demo.verify(legacy, "demo2026")).resolves.toBe(true);
  });
});

it("createApp wires injected services into handlers", async () => {
  const app = createApp(() => buildServices(env as unknown as Env));
  const res = await app.request("https://example.com/api/health");
  expect(res.status).toBe(200);
  await expect(res.json()).resolves.toEqual({ ok: true });
});
