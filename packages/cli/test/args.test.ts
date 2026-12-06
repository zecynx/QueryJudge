import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT_OK, EXIT_USAGE, main } from "../src/main";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    deps: {
      stdout: (text: string) => out.push(text),
      stderr: (text: string) => err.push(text),
    },
  };
}

describe("main config", () => {
  it("redacts the token to its last four characters in config show", async () => {
    const c = capture();
    const code = await main(["config", "show"], {
      ...c.deps,
      env: {
        QUERYJUDGE_BASE_URL: "https://qj.example.com",
        QUERYJUDGE_API_TOKEN: "qj_secret_value_1234",
      },
      home: mkdtempSync(join(tmpdir(), "qj-cli-")),
    });
    expect(code).toBe(EXIT_OK);
    const output = c.out.join("");
    expect(output).toContain("1234");
    expect(output).not.toContain("qj_secret_value_1234");
    expect(output).not.toContain("qj_secret_value");
    expect(output).toContain("https://qj.example.com");
  });

  it("prints the resolved config path", async () => {
    const c = capture();
    const home = mkdtempSync(join(tmpdir(), "qj-cli-"));
    const code = await main(["config", "path"], { ...c.deps, env: {}, home });
    expect(code).toBe(EXIT_OK);
    expect(c.out.join("").trim()).toBe(
      join(home, ".config/queryjudge/config.json"),
    );
  });
});

describe("main usage", () => {
  it("returns EXIT_USAGE for an unknown subcommand", async () => {
    const c = capture();
    const code = await main(["nope"], {
      ...c.deps,
      env: {},
      home: mkdtempSync(join(tmpdir(), "qj-cli-")),
    });
    expect(code).toBe(EXIT_USAGE);
    expect(c.err.join("")).toContain("nope");
  });

  it("returns EXIT_USAGE for an unknown option", async () => {
    const c = capture();
    const code = await main(["--bogus"], {
      ...c.deps,
      env: {},
      home: mkdtempSync(join(tmpdir(), "qj-cli-")),
    });
    expect(code).toBe(EXIT_USAGE);
  });

  it("returns EXIT_USAGE for a not-yet-implemented command", async () => {
    const c = capture();
    const code = await main(["rounds"], {
      ...c.deps,
      env: {},
      home: mkdtempSync(join(tmpdir(), "qj-cli-")),
    });
    expect(code).toBe(EXIT_USAGE);
    expect(c.err.join("")).toContain("rounds");
  });

  it("prints usage and returns EXIT_OK for --help", async () => {
    const c = capture();
    const code = await main(["--help"], {
      ...c.deps,
      env: {},
      home: mkdtempSync(join(tmpdir(), "qj-cli-")),
    });
    expect(code).toBe(EXIT_OK);
    expect(c.out.join("")).toContain("Usage");
  });
});
