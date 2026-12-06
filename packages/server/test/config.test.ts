import { describe, expect, it } from "vitest";
import { formatPgUrlForLog, loadConfig } from "../src/config";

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
      cookieSecure: true,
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
      COOKIE_SECURE: "false",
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
      cookieSecure: false,
    });
  });

  it("keeps Secure cookies unless COOKIE_SECURE is the literal false", () => {
    expect(loadConfig({ COOKIE_SECURE: "FALSE" }).cookieSecure).toBe(true);
    expect(loadConfig({ COOKIE_SECURE: "0" }).cookieSecure).toBe(true);
    expect(loadConfig({ COOKIE_SECURE: "false" }).cookieSecure).toBe(false);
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

  it("leaves the database URL unset by default", () => {
    expect(loadConfig({}).databaseUrl).toBeUndefined();
  });

  it("prefers DATABASE_URL and ignores DATABASE_PATH", () => {
    const cfg = loadConfig({
      DATABASE_URL: "postgres://u:p@h:5432/db",
      DATABASE_PATH: "/data/x.db",
    });
    expect(cfg.databaseUrl).toBe("postgres://u:p@h:5432/db");
  });

  it("defaults the database pool size", () => {
    expect(loadConfig({}).databasePoolSize).toBe(10);
    expect(loadConfig({ DATABASE_POOL_SIZE: "25" }).databasePoolSize).toBe(25);
  });

  it("validates DATABASE_POOL_SIZE", () => {
    expect(() => loadConfig({ DATABASE_POOL_SIZE: "0" })).toThrow(/DATABASE_POOL_SIZE/);
    expect(() => loadConfig({ DATABASE_POOL_SIZE: "many" })).toThrow(/DATABASE_POOL_SIZE/);
  });

  it("defaults PG migrations dir", () => {
    expect(loadConfig({}).pgMigrationsDir).toBe("../core/drizzle-pg");
    expect(loadConfig({ PG_MIGRATIONS_DIR: "/app/drizzle-pg" }).pgMigrationsDir).toBe(
      "/app/drizzle-pg",
    );
  });

  it("redacts the database password in logs", () => {
    expect(formatPgUrlForLog("postgres://u:secret@db.internal:5432/qj")).toBe(
      "postgres://db.internal:5432/qj",
    );
    expect(formatPgUrlForLog("postgresql://u:p%40ss@db:5432/qj?sslmode=require")).toBe(
      "postgresql://db:5432/qj",
    );
    expect(formatPgUrlForLog("postgres://db/qj")).toBe("postgres://db/qj");
  });
});
