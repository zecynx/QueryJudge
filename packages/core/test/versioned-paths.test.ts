import { beforeAll, describe, expect, it } from "vitest";
import { SELF, applyD1Migrations, env } from "./helpers";

const BASE = "http://example.com";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("versioned api paths", () => {
  it("serves health and setup status on both prefixes", async () => {
    for (const path of ["/api/health", "/v1/health"]) {
      const res = await SELF.fetch(`${BASE}${path}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    for (const path of ["/api/setup/status", "/v1/setup/status"]) {
      const res = await SELF.fetch(`${BASE}${path}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ needsSetup: true });
    }
  });

  it("keeps bare and unknown paths behind auth on both prefixes", async () => {
    for (const path of ["/api", "/v1", "/api/does-not-exist", "/v1/does-not-exist"]) {
      const res = await SELF.fetch(`${BASE}${path}`);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
  });
});
