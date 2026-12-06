// Fixture tests for check-client-boundary.mjs. Runs with Node's built-in test
// runner: `node --test scripts/check-client-boundary.test.mjs` (no new deps).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(
  new URL("./check-client-boundary.mjs", import.meta.url),
);

const roots = [];

/** Creates a throwaway repo root with the given repo-relative files. */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "client-check-boundary-"));
  roots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return root;
}

function run(root) {
  const result = spawnSync(process.execPath, [scriptPath, root], {
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("check-client-boundary.mjs", () => {
  it("passes a clean client fixture, including relative side-effect imports", () => {
    const root = fixture({
      "packages/cli/src/entry.ts":
        'import "./styles.css";\nimport "./setup.js";\nimport { client } from "@queryjudge/api-client";\nexport { client };\n',
      "packages/cli/package.json": JSON.stringify({
        name: "@queryjudge/cli",
        dependencies: { "@queryjudge/api-client": "workspace:*" },
      }),
    });

    const result = run(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /client boundary check passed/);
  });

  it("rejects a bare side-effect import of @queryjudge/core", () => {
    const root = fixture({
      "packages/cli/src/entry.ts": 'import "@queryjudge/core/register";\n',
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /packages\/cli\/src\/entry\.ts:1: @queryjudge\/core/);
  });

  it("rejects a bare side-effect import of @cloudflare/", () => {
    const root = fixture({
      "packages/mcp/src/entry.ts": 'import "@cloudflare/workers-types";\n',
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /packages\/mcp\/src\/entry\.ts:1: @cloudflare\/\*/);
  });

  it("still rejects static, dynamic and require forms", () => {
    const root = fixture({
      "packages/cli/src/entry.ts":
        'import type { Env } from "@queryjudge/worker/env";\n' +
        'export * from "@queryjudge/server/app";\n' +
        'const lazy = () => import("@queryjudge/web");\n' +
        'const legacy = require("@cloudflare/workers-types");\n',
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /entry\.ts:1: @queryjudge\/worker/);
    assert.match(result.stderr, /entry\.ts:2: @queryjudge\/server/);
    assert.match(result.stderr, /entry\.ts:3: @queryjudge\/web/);
    assert.match(result.stderr, /entry\.ts:4: @cloudflare\/\*/);
  });

  it("rejects banned workspace packages in dependency fields", () => {
    const root = fixture({
      "packages/cli/package.json": JSON.stringify({
        name: "@queryjudge/cli",
        dependencies: { "@queryjudge/api-client": "workspace:*" },
        devDependencies: { "@queryjudge/core": "workspace:*" },
      }),
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /packages\/cli\/package\.json:\d+: @queryjudge\/core/);
  });
});
