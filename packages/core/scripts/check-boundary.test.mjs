// Fixture tests for check-boundary.mjs. Runs with Node's built-in test
// runner: `node --test scripts/check-boundary.test.mjs` (no new deps).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(
  new URL("./check-boundary.mjs", import.meta.url),
);

const roots = [];

/** Creates a throwaway package root with the given src-relative files. */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "core-check-boundary-"));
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

describe("check-boundary.mjs", () => {
  it("passes a clean fixture, including the dialect unixepoch exemption", () => {
    const root = fixture({
      "src/routes/foo.ts": "export const ok = true;\n",
      "src/db/dialect.ts": "const stamp = sql`unixepoch()`;\n",
    });

    const result = run(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /boundary check passed/);
  });

  it("rejects @cloudflare/ imports", () => {
    const root = fixture({
      "src/routes/foo.ts": 'import type { Env } from "@cloudflare/workers-types";\n',
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/routes\/foo\.ts:1: @cloudflare\//);
  });

  it("rejects c.env. property access", () => {
    const root = fixture({
      "src/judging/foo.ts": "const db = c.env.DB;\n",
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/judging\/foo\.ts:1: c\.env\./);
  });

  it("rejects db.batch( anywhere in core", () => {
    const root = fixture({
      "src/db/client.ts": "await db.batch(statements);\n",
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/db\/client\.ts:1: db\.batch\(/);
  });

  it("rejects .run(sql anywhere in core", () => {
    const root = fixture({
      "src/routes/foo.ts": "await db.run(sql`select 1`);\n",
      "src/judging/bar.ts": "await handle.run(sql`select 1`);\n",
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/routes\/foo\.ts:1: \.run\(sql/);
    assert.match(result.stderr, /src\/judging\/bar\.ts:1: \.run\(sql/);
  });

  it("rejects a new unixepoch() in an arbitrary route file", () => {
    const root = fixture({
      "src/routes/foo.ts": "const stamp = sql`unixepoch()`;\n",
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/routes\/foo\.ts:1: unixepoch\(\)/);
  });

  it("rejects unixepoch() outside the dialect boundary", () => {
    const root = fixture({
      "src/judging/reuse.ts": "const stamp = sql`unixepoch()`;\n",
      "src/routes/invalidations.ts": "const stamp = sql`unixepoch()`;\n",
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/judging\/reuse\.ts:1: unixepoch\(\)/);
    assert.match(result.stderr, /src\/routes\/invalidations\.ts:1: unixepoch\(\)/);
  });

  it("rejects a new unixepoch() in src/routes/x.ts", () => {
    const root = fixture({
      "src/routes/x.ts": "const stamp = sql`unixepoch()`;\n",
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/routes\/x\.ts:1: unixepoch\(\)/);
  });

  it("rejects drizzle-orm/d1 imports", () => {
    const root = fixture({
      "src/db/client.ts": 'import { drizzle } from "drizzle-orm/d1";\n',
    });

    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/db\/client\.ts:1: drizzle-orm\/d1/);
  });
});
