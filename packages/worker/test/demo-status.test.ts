/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { app } from "../src/index";

const BASE = "http://example.com";

describe("GET /api/demo/status", () => {
  it("returns demo:false when DEMO_MODE is unset", async () => {
    const res = await app.request(`${BASE}/api/demo/status`, {}, env as Env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ demo: false });
  });

  it("returns demo:true with resetCron when DEMO_MODE=true", async () => {
    const res = await app.request(
      `${BASE}/api/demo/status`,
      {},
      { ...env, DEMO_MODE: "true" } as Env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ demo: true, resetCron: "17 3 * * *" });
  });
});
