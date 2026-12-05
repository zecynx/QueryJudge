import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

describe("loadConfig", () => {
  it("applies the documented defaults", () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      port: 3000,
      host: "0.0.0.0",
      databasePath: "./data/queryjudge.db",
      migrationsDir: "../core/drizzle",
      staticDir: "../web/dist",
      masterKey: "",
      credentialKey: undefined,
      demoMode: false,
      scoringConcurrency: 2,
    });
  });

  it("reads overrides from the environment", () => {
    const config = loadConfig({
      PORT: "8080",
      HOST: "127.0.0.1",
      DATABASE_PATH: "/data/qj.db",
      MIGRATIONS_DIR: "/app/drizzle",
      STATIC_DIR: "/app/public",
      MASTER_KEY: "mk",
      CREDENTIAL_KEY: "ck",
      DEMO_MODE: "true",
      DEMO_RESET_TOKEN: "token",
      SCORING_CONCURRENCY: "5",
    });
    expect(config).toMatchObject({
      port: 8080,
      host: "127.0.0.1",
      databasePath: "/data/qj.db",
      migrationsDir: "/app/drizzle",
      staticDir: "/app/public",
      masterKey: "mk",
      credentialKey: "ck",
      demoMode: true,
      demoResetToken: "token",
      scoringConcurrency: 5,
    });
  });

  it("rejects a non-numeric port", () => {
    expect(() => loadConfig({ PORT: "http" })).toThrow(/PORT/);
  });

  it("allows port 0 for an ephemeral listener", () => {
    expect(loadConfig({ PORT: "0" }).port).toBe(0);
  });

  it("rejects a non-positive concurrency", () => {
    expect(() => loadConfig({ SCORING_CONCURRENCY: "0" })).toThrow(/SCORING_CONCURRENCY/);
  });
});
