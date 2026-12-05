/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { argon2PasswordHasher } from "../src/adapters/cloudflare/passwords";
import { createDb } from "../src/db/client";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_PASSWORD,
  DEMO_PROJECT_ID,
  DEMO_RATER_EMAIL,
} from "@queryjudge/core/demo/constants";
import { seedDemoBase } from "@queryjudge/core/demo/seed-base";
import type { Env } from "../src/env";
import { app } from "../src/index";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const BASE = "http://example.com";
const DEMO_ENV = { ...env, DEMO_MODE: "true" } as Env;

async function loginDemo(testEnv: Env, email: string = DEMO_ADMIN_EMAIL): Promise<string> {
  const res = await app.request(
    `${BASE}/api/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: DEMO_PASSWORD }),
    },
    testEnv,
  );
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0];
}

describe("demo write guard", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const db = createDb(DEMO_ENV);
    await seedDemoBase(db, argon2PasswordHasher);
  });

  it("blocks destructive endpoints for the demo admin in demo mode", async () => {
    const cookie = await loginDemo(DEMO_ENV);
    const headers = { "Content-Type": "application/json", cookie };

    const del = await app.request(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}`,
      { method: "DELETE", headers },
      DEMO_ENV,
    );
    expect(del.status).toBe(403);
    expect(await del.json()).toEqual({ error: "demo_guarded" });

    const patch = await app.request(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}`,
      { method: "PATCH", headers, body: JSON.stringify({ name: "篡改" }) },
      DEMO_ENV,
    );
    expect(patch.status).toBe(403);
    expect(await patch.json()).toEqual({ error: "demo_guarded" });

    // Reads and the evaluation workflow stay open.
    const get = await app.request(`${BASE}/api/projects/${DEMO_PROJECT_ID}`, { headers }, DEMO_ENV);
    expect(get.status).toBe(200);

    const create = await app.request(
      `${BASE}/api/projects`,
      { method: "POST", headers, body: JSON.stringify({ name: "访客建的项目" }) },
      DEMO_ENV,
    );
    expect(create.status).toBe(201);
  });

  it("the demo rater hits the role gate (not demo_guarded) on guarded endpoints", async () => {
    // requireRole runs before demoGuard, so the rater account is rejected as
    // a plain 403 forbidden; the guard's account list still covers it as
    // defense in depth.
    const cookie = await loginDemo(DEMO_ENV, DEMO_RATER_EMAIL);
    const headers = { "Content-Type": "application/json", cookie };

    const patch = await app.request(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}`,
      { method: "PATCH", headers, body: JSON.stringify({ name: "篡改" }) },
      DEMO_ENV,
    );
    expect(patch.status).toBe(403);
    expect(await patch.json()).toEqual({ error: "forbidden" });
  });

  it("blocks outbound-call and config-mutation endpoints for the demo user", async () => {
    const cookie = await loginDemo(DEMO_ENV);
    const headers = { "Content-Type": "application/json", cookie };
    const p = `${BASE}/api/projects/${DEMO_PROJECT_ID}`;

    const cases: Array<[string, string, unknown?]> = [
      // LLM configs: create / mutate / real provider calls
      ["POST", `${p}/llm-configs`, { name: "x", provider: "workers_ai", model: "m" }],
      ["PATCH", `${p}/llm-configs/demo-llm-config`, { enabled: false }],
      ["POST", `${p}/llm-configs/demo-llm-config/test`, { query_text: "耳机" }],
      ["POST", `${p}/llm-configs/demo-llm-config/calibrations`],
      // Search sources: create / mutate / real fetch
      ["POST", `${p}/search-sources`, { name: "x" }],
      ["PATCH", `${p}/search-sources/demo-ss`, { name: "y" }],
      ["POST", `${p}/search-sources/demo-ss/test`, { query_text: "耳机" }],
      // Golden bank: delisting every task would gut the exam showcase
      ["PATCH", `${p}/golden-tasks/demo-gt-1`, { active: false }],
    ];
    for (const [method, url, body] of cases) {
      const res = await app.request(
        url,
        { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
        DEMO_ENV,
      );
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(await res.json(), `${method} ${url}`).toEqual({ error: "demo_guarded" });
    }
  });

  it("does not block when DEMO_MODE is off", async () => {
    const db = createDb(env as Env);
    await seedDemoBase(db, argon2PasswordHasher);
    const cookie = await loginDemo(env as Env);
    const headers = { "Content-Type": "application/json", cookie };

    const patch = await app.request(
      `${BASE}/api/projects/${DEMO_PROJECT_ID}`,
      { method: "PATCH", headers, body: JSON.stringify({ name: "正常改名" }) },
      env as Env,
    );
    expect(patch.status).not.toBe(403);
    expect(patch.status).toBe(200);
  });

  it("blocks api token management for the demo account in demo mode", async () => {
    const cookie = await loginDemo(DEMO_ENV);
    const res = await app.request(
      `${BASE}/api/tokens`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify({ name: "demo-token" }),
      },
      DEMO_ENV,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "demo_guarded" });
  });

  it("members management stays 403 via the role gate", async () => {
    const cookie = await loginDemo(DEMO_ENV);
    const res = await app.request(
      `${BASE}/api/members`,
      { headers: { cookie } },
      DEMO_ENV,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });
});
