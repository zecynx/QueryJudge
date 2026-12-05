/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { buildServices } from "../src/adapters/cloudflare/services";
import type { Env } from "../src/env";
import { createApp } from "../src/runtime/app";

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
    expect(services.queues.searchFetch).toBe(env.SEARCH_FETCH);
    expect(services.queues.llmAnnotate).toBe(env.LLM_ANNOTATE);
  });

  it("maps config flags", () => {
    const services = buildServices({ ...env, DEMO_MODE: "true" } as unknown as Env);
    expect(services.config.demoMode).toBe(true);
    expect(services.config.masterKey).toBe(env.MASTER_KEY);
  });

  it("produces compatible argon2id hashes", async () => {
    const { passwords } = buildServices(env as unknown as Env);
    const hash = await passwords.hash("correct horse battery staple");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).toContain("m=65536,t=3,p=1");
    expect(await passwords.verify(hash, "correct horse battery staple")).toBe(true);
    expect(await passwords.verify(hash, "wrong")).toBe(false);
  });
});

it("createApp wires injected services into handlers", async () => {
  const app = createApp(() => buildServices(env as unknown as Env));
  const res = await app.request("https://example.com/api/health");
  expect(res.status).toBe(200);
  await expect(res.json()).resolves.toEqual({ ok: true });
});
