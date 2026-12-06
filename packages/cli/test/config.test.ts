import {
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultConfigPath,
  resolveConfig,
  writeConfig,
} from "../src/config";
import { ConfigError, UsageError } from "../src/errors";

describe("resolveConfig", () => {
  it("prefers flags over env over file", () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const path = join(dir, "config.json");
    writeConfig(path, { baseUrl: "https://file", token: "qj_file" });
    const cfg = resolveConfig({
      flags: { baseUrl: "https://flag" },
      env: { QUERYJUDGE_API_TOKEN: "qj_env", QUERYJUDGE_API_PREFIX: "/api" },
      configPath: path,
    });
    expect(cfg.baseUrl).toBe("https://flag");
    expect(cfg.token).toBe("qj_env");
    expect(cfg.apiPrefix).toBe("/api");
    expect(cfg.requestTimeoutMs).toBe(10_000);
  });

  it("falls back to file values and defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const path = join(dir, "config.json");
    writeConfig(path, {
      baseUrl: "https://file",
      token: "qj_file",
      apiPrefix: "/api",
    });
    const cfg = resolveConfig({ flags: {}, env: {}, configPath: path });
    expect(cfg.baseUrl).toBe("https://file");
    expect(cfg.token).toBe("qj_file");
    expect(cfg.apiPrefix).toBe("/api");
    expect(cfg.requestTimeoutMs).toBe(10_000);
    expect(cfg.configPath).toBe(path);
  });

  it("ignores empty env values and falls back to the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const path = join(dir, "config.json");
    writeConfig(path, {
      baseUrl: "https://file",
      token: "qj_file",
      apiPrefix: "/api",
    });
    const cfg = resolveConfig({
      flags: {},
      env: {
        QUERYJUDGE_BASE_URL: "",
        QUERYJUDGE_API_TOKEN: "   ",
        QUERYJUDGE_API_PREFIX: "",
      },
      configPath: path,
    });
    expect(cfg.baseUrl).toBe("https://file");
    expect(cfg.token).toBe("qj_file");
    expect(cfg.apiPrefix).toBe("/api");
  });

  it("parses QUERYJUDGE_TIMEOUT_MS as milliseconds", () => {
    const cfg = resolveConfig({
      flags: { baseUrl: "https://qj", token: "qj_x" },
      env: { QUERYJUDGE_TIMEOUT_MS: "2500" },
    });
    expect(cfg.requestTimeoutMs).toBe(2500);
  });

  it("keeps --timeout out of the per-request timeout", () => {
    const cfg = resolveConfig({
      flags: { baseUrl: "https://qj", token: "qj_x", timeoutMs: 300 },
      env: { QUERYJUDGE_TIMEOUT_MS: "2500" },
    });
    expect(cfg.requestTimeoutMs).toBe(2500);
  });

  it("uses the default request timeout when only --timeout is set", () => {
    const cfg = resolveConfig({
      flags: { baseUrl: "https://qj", token: "qj_x", timeoutMs: 3_600_000 },
      env: {},
    });
    expect(cfg.requestTimeoutMs).toBe(10_000);
  });
});

describe("writeConfig", () => {
  it("writes a 0600 config file", () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const path = join(dir, "config.json");
    writeConfig(path, { baseUrl: "https://qj", token: "qj_x" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      baseUrl: "https://qj",
      token: "qj_x",
    });
  });

  it("creates parent directories with owner-only permissions", () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const path = join(dir, "nested", "config.json");
    writeConfig(path, { baseUrl: "https://qj", token: "qj_x" });
    expect(statSync(join(dir, "nested")).mode & 0o777).toBe(0o700);
  });

  it("replaces an existing file atomically", () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const path = join(dir, "config.json");
    writeConfig(path, { baseUrl: "https://one", token: "qj_one" });
    writeConfig(path, { baseUrl: "https://two", token: "qj_two" });
    expect(JSON.parse(readFileSync(path, "utf8")).baseUrl).toBe("https://two");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.getuid?.() === 0)(
    "wraps an uncreatable ancestor directory in ConfigError",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
      const ancestor = join(dir, "not-a-directory");
      writeFileSync(ancestor, "x");
      const path = join(ancestor, "nested", "config.json");

      expect(() =>
        writeConfig(path, { baseUrl: "https://qj", token: "qj_x" }),
      ).toThrow(ConfigError);
      expect(existsSync(path)).toBe(false);
    },
  );
});

describe("resolveConfig errors", () => {
  it("rejects a missing url or token with a usage error", () => {
    expect(() =>
      resolveConfig({ flags: { token: "qj_x" }, env: {} }),
    ).toThrow(UsageError);
    expect(() =>
      resolveConfig({ flags: { baseUrl: "https://qj" }, env: {} }),
    ).toThrow(UsageError);
    expect(() => resolveConfig({ flags: {}, env: {} })).toThrow(UsageError);
  });

  it("does not echo the token in error messages", () => {
    const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const path = join(dir, "config.json");
    writeFileSync(
      path,
      JSON.stringify({
        baseUrl: "https://qj",
        token: { secret: "qj_secret_token" },
      }),
    );
    try {
      resolveConfig({ flags: {}, env: {}, configPath: path });
    } catch (error) {
      expect(String(error)).not.toContain("qj_secret_token");
      expect(String(error)).toContain(path);
      return;
    }
    throw new Error("expected resolveConfig to throw");
  });
});

describe("defaultConfigPath", () => {
  it("honors XDG_CONFIG_HOME", () => {
    expect(
      defaultConfigPath({
        env: { XDG_CONFIG_HOME: "/xdg" },
        home: "/home/qj",
      }),
    ).toBe("/xdg/queryjudge/config.json");
  });

  it("falls back to the home directory", () => {
    expect(defaultConfigPath({ env: {}, home: "/home/qj" })).toBe(
      "/home/qj/.config/queryjudge/config.json",
    );
  });
});
