#!/usr/bin/env node
/**
 * scripts/e2e-mcp.mjs — end-to-end smoke test: real worker + stdio MCP client
 *
 * Proves the whole chain the M9b package ships:
 *
 *   1. apply local D1 migrations, then spawn `wrangler dev` on an isolated
 *      local persistence dir and wait for GET /api/health;
 *   2. build REST fixtures with plain fetch (cookie session): first-user
 *      register → project → queries → draft round → results → golden tasks →
 *      start round → invite rater → API tokens;
 *   3. build the MCP package and connect to `node packages/mcp/dist/index.js`
 *      over the SDK's stdio transport;
 *   4. participation chain: exam pass → next_task → submit_task →
 *      my_assignments;
 *   5. analysis chain (admin token): list_projects → list_rounds →
 *      get_round_metrics (asserts the `overall` block);
 *   6. always kill the worker/MCP children.
 *
 * SDK resolution: `@modelcontextprotocol/sdk` is a dependency of packages/mcp,
 * so this script resolves its client via createRequire() anchored at
 * packages/mcp/package.json. No root devDependency is added.
 *
 * Usage: pnpm e2e:mcp   (manual / pre-release only — not wired into CI or
 * `pnpm -r test`).
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT_START = 8799;
const HEALTH_TIMEOUT_MS = 60_000;
const PERSIST_DIR = mkdtempSync(join(tmpdir(), "queryjudge-e2e-"));

// ---------------------------------------------------------------------------
// SDK — resolved from packages/mcp, not the root workspace.
// ---------------------------------------------------------------------------
const mcpRequire = createRequire(join(ROOT, "packages", "mcp", "package.json"));
let Client;
let StdioClientTransport;
try {
  ({ Client } = mcpRequire("@modelcontextprotocol/sdk/client/index.js"));
  ({ StdioClientTransport } = mcpRequire("@modelcontextprotocol/sdk/client/stdio.js"));
} catch (error) {
  console.error(
    `[e2e:mcp] cannot resolve @modelcontextprotocol/sdk from packages/mcp: ${
      error instanceof Error ? error.message : String(error)
    }\nRun \`pnpm install\` first.`,
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Tiny logging / assertion helpers.
// ---------------------------------------------------------------------------
let currentStep = "startup";
const workerLog = [];
const mcpLogs = [];

function step(name) {
  currentStep = name;
  console.log(`[e2e:mcp] ── ${name}`);
}

function log(message) {
  console.log(`[e2e:mcp] ${message}`);
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function recordLog(lines, data, cap = 500) {
  for (const line of String(data).split(/\r?\n/)) {
    if (line.trim() !== "") {
      lines.push(line);
      if (lines.length > cap) lines.shift();
    }
  }
}

function tail(lines, count = 40) {
  return lines.slice(-count).join("\n");
}

/** Base env copy without undefined values (MCP transport requires strings). */
function childEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  return { ...env, ...extra };
}

// ---------------------------------------------------------------------------
// Process helpers.
// ---------------------------------------------------------------------------
function runSync(label, command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: childEnv({ CI: "1" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `${label} failed (exit ${result.status ?? "signal"}):\n` +
        `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim(),
    );
  }
  return result;
}

async function findFreePort(start) {
  for (let port = start; port < start + 20; port++) {
    const free = await new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.once("listening", () => server.close(() => resolve(true)));
      server.listen(port, "127.0.0.1");
    });
    if (free) return port;
  }
  throw new Error(`no free port in ${start}..${start + 19}`);
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

/** Kills the whole process group (wrangler dev spawns workerd children). */
async function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // already gone
      }
    }
  };
  signalGroup("SIGTERM");
  if (await waitForExit(child, 8_000)) return;
  signalGroup("SIGKILL");
  await waitForExit(child, 3_000);
}

// ---------------------------------------------------------------------------
// REST session with a minimal cookie jar (auth uses cookie sessions).
// ---------------------------------------------------------------------------
class Rest {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  async request(method, path, body) {
    const headers = { accept: "application/json" };
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    }
    let payload;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new Error(
        `${method} ${path} — network error: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // Node exposes multiple Set-Cookie headers via getSetCookie().
    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }

    const text = await response.text();
    let data = null;
    if (text !== "") {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      throw new Error(
        `${method} ${path} → HTTP ${response.status}: ${
          typeof data === "string" ? data : JSON.stringify(data)
        }`,
      );
    }
    return data;
  }
}

// ---------------------------------------------------------------------------
// MCP stdio client helpers.
// ---------------------------------------------------------------------------
async function connectMcp({ baseUrl, token, label }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, "packages", "mcp", "dist", "index.js")],
    cwd: ROOT,
    env: childEnv({
      QUERYJUDGE_BASE_URL: baseUrl,
      QUERYJUDGE_API_TOKEN: token,
      // Pin the versioned prefix so a developer's shell cannot point the
      // smoke test at the legacy /api alias.
      QUERYJUDGE_API_PREFIX: "/v1",
    }),
    stderr: "pipe",
  });

  const logLines = [];
  mcpLogs.push(logLines);
  transport.stderr?.on("data", (data) => recordLog(logLines, data));

  const client = new Client({ name: `queryjudge-e2e-${label}`, version: "0.0.0" });
  try {
    await client.connect(transport);
  } catch (error) {
    await transport.close().catch(() => {});
    throw new Error(
      `MCP ${label} client failed to connect: ${
        error instanceof Error ? error.message : String(error)
      }\n${tail(logLines)}`.trim(),
    );
  }
  return { client, transport, logLines };
}

async function callTool(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text =
    Array.isArray(result.content) && result.content.length > 0
      ? result.content
          .filter((item) => item.type === "text")
          .map((item) => item.text)
          .join("\n")
      : "";
  if (result.isError) {
    throw new Error(`${name} returned an error: ${text}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${name} returned non-JSON text: ${text.slice(0, 500)}`);
  }
}

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------
const QUERIES = [
  { text: "wireless earbuds", category: "audio", frequency: 1000 },
  { text: "running shoes", category: "sports", frequency: 800 },
  { text: "insulated bottle", category: "home", frequency: 600 },
];

// Each query gets two products; the first is also a golden task with a known
// grade (3 / 2 / 0). The exam draws these golden tasks, so the rater answers
// with the same known grades and scores 100%.
const KNOWN_GRADES = [3, 2, 0];
const PRODUCTS = QUERIES.flatMap((query, qi) => [
  {
    query: query.text,
    product_id: `P${qi + 1}-1`,
    title: `Product ${qi + 1} Alpha`,
    rank: 1,
    price: `${(qi + 1) * 100}.00`,
  },
  {
    query: query.text,
    product_id: `P${qi + 1}-2`,
    title: `Product ${qi + 1} Beta`,
    rank: 2,
    price: `${(qi + 1) * 50}.00`,
  },
]);

function toCsv(rows) {
  const escape = (cell) => {
    const value = String(cell);
    return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  };
  return `${rows.map((row) => row.map(escape).join(",")).join("\n")}\n`;
}

const QUERIES_CSV = toCsv([
  ["query", "category", "frequency"],
  ...QUERIES.map((q) => [q.text, q.category, q.frequency]),
]);

const RESULTS_CSV = toCsv([
  ["query", "product_id", "title", "rank", "category", "image_url", "price"],
  ...PRODUCTS.map((p) => [
    p.query,
    p.product_id,
    p.title,
    p.rank,
    "e2e",
    "",
    p.price,
  ]),
]);

// ---------------------------------------------------------------------------
// Main flow.
// ---------------------------------------------------------------------------
let worker = null;
let workerPort = null;
let baseUrl = null;
const mcpConnections = [];
let success = false;

try {
  // Step 1 — local D1 migrations + real wrangler dev.
  step("step 1/6: local D1 migrations + wrangler dev");
  runSync("wrangler d1 migrations apply", "pnpm", [
    "--filter",
    "worker",
    "exec",
    "wrangler",
    "d1",
    "migrations",
    "apply",
    "DB",
    "--local",
    "--persist-to",
    PERSIST_DIR,
    "--force",
  ]);
  log(`migrations applied to isolated persist dir ${PERSIST_DIR}`);

  workerPort = await findFreePort(PORT_START);
  baseUrl = `http://127.0.0.1:${workerPort}`;
  log(`starting wrangler dev on ${baseUrl}`);

  worker = spawn(
    "pnpm",
    [
      "--filter",
      "worker",
      "exec",
      "wrangler",
      "dev",
      "--port",
      String(workerPort),
      "--persist-to",
      PERSIST_DIR,
    ],
    {
      cwd: ROOT,
      env: childEnv({ CI: "1" }),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  worker.stdout.on("data", (data) => recordLog(workerLog, data));
  worker.stderr.on("data", (data) => recordLog(workerLog, data));

  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let healthy = false;
  while (Date.now() < deadline) {
    if (worker.exitCode !== null || worker.signalCode !== null) {
      throw new Error(
        `wrangler dev exited before becoming healthy (code ${worker.exitCode}, signal ${worker.signalCode})\n${tail(workerLog)}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        healthy = true;
        break;
      }
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  if (!healthy) {
    throw new Error(
      `worker did not answer GET /api/health within ${HEALTH_TIMEOUT_MS / 1000}s\n${tail(workerLog)}`,
    );
  }
  log("worker healthy (GET /api/health → 200)");

  // Step 2 — REST fixtures.
  step("step 2/6: REST fixtures");
  const admin = new Rest(baseUrl);
  const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const adminEmail = `e2e-admin-${runId}@e2e.local`;
  const raterEmail = `e2e-rater-${runId}@e2e.local`;
  const password = `pw-${runId}`;

  const registered = await admin.request("POST", "/api/auth/register", {
    email: adminEmail,
    name: "E2E Admin",
    password,
  });
  assert(registered?.user?.id, "register did not return a user id");
  log(`admin registered (${adminEmail})`);

  const project = await admin.request("POST", "/api/projects", {
    name: `E2E project ${runId}`,
  });
  assert(project?.id, "project creation did not return an id");
  log(`project created: ${project.id}`);

  const importedQueries = await admin.request(
    "POST",
    `/api/projects/${project.id}/queries/import`,
    { format: "csv", content: QUERIES_CSV },
  );
  assert(
    importedQueries?.imported === QUERIES.length,
    `expected ${QUERIES.length} queries imported, got ${JSON.stringify(importedQueries)}`,
  );
  log(`queries imported: ${importedQueries.imported}`);

  const queryList = await admin.request(
    "GET",
    `/api/projects/${project.id}/queries?limit=500`,
  );
  const queryIdByText = new Map(
    (queryList?.queries ?? []).map((q) => [q.text, q.id]),
  );
  for (const query of QUERIES) {
    assert(queryIdByText.has(query.text), `query "${query.text}" not found after import`);
  }

  const createdRound = await admin.request(
    "POST",
    `/api/projects/${project.id}/rounds`,
    { name: `E2E round ${runId}` },
  );
  const roundId = createdRound?.round?.id;
  assert(roundId, "round creation did not return an id");
  assert(
    createdRound.round.status === "draft",
    `expected draft round, got ${createdRound.round.status}`,
  );
  log(`draft round created: ${roundId}`);

  const importedResults = await admin.request(
    "POST",
    `/api/rounds/${roundId}/import-results`,
    { format: "csv", content: RESULTS_CSV },
  );
  assert(
    importedResults?.pairs_created === PRODUCTS.length,
    `expected ${PRODUCTS.length} pairs, got ${JSON.stringify(importedResults)}`,
  );
  log(`results imported: ${importedResults.pairs_created} pairs`);

  // Known-grade golden tasks drive the exam: one per query, first product.
  const gradesByQuery = new Map();
  for (let i = 0; i < QUERIES.length; i++) {
    const query = QUERIES[i];
    const product = PRODUCTS.find((p) => p.query === query.text && p.rank === 1);
    const grade = KNOWN_GRADES[i];
    const golden = await admin.request(
      "POST",
      `/api/projects/${project.id}/golden-tasks`,
      {
        query_id: queryIdByText.get(query.text),
        product_id: product.product_id,
        grade,
        rationale: `e2e known grade ${grade}`,
      },
    );
    assert(golden?.id, `golden task for "${query.text}" was not created`);
    gradesByQuery.set(query.text, grade);
  }
  log(`golden tasks created: ${gradesByQuery.size} (grades ${KNOWN_GRADES.join(",")})`);

  const startedRound = await admin.request("POST", `/api/rounds/${roundId}/start`);
  assert(
    startedRound?.round?.status === "rating",
    `expected started round to be rating, got ${JSON.stringify(startedRound)}`,
  );
  log(`round started: status=${startedRound.round.status}`);

  const invited = await admin.request("POST", "/api/members", {
    email: raterEmail,
    name: "E2E Rater",
    role: "rater",
  });
  assert(invited?.initialPassword, "member invite did not return an initial password");
  log(`rater invited: ${raterEmail}`);

  const raterSession = new Rest(baseUrl);
  await raterSession.request("POST", "/api/auth/login", {
    email: raterEmail,
    password: invited.initialPassword,
  });
  const raterTokenResponse = await raterSession.request("POST", "/api/tokens", {
    name: "e2e-rater",
  });
  assert(raterTokenResponse?.token, "rater token was not returned");
  const raterToken = raterTokenResponse.token;
  log(`rater token created: ${raterTokenResponse.prefix}…`);

  const adminTokenResponse = await admin.request("POST", "/api/tokens", {
    name: "e2e-admin",
  });
  assert(adminTokenResponse?.token, "admin token was not returned");
  const adminToken = adminTokenResponse.token;
  log(`admin token created: ${adminTokenResponse.prefix}…`);

  // Step 3 — build MCP and connect two stdio clients.
  step("step 3/6: build api-client + MCP, connect stdio clients");
  runSync("pnpm --filter @queryjudge/api-client build", "pnpm", [
    "--filter",
    "@queryjudge/api-client",
    "build",
  ]);
  runSync("pnpm --filter @queryjudge/mcp build", "pnpm", [
    "--filter",
    "@queryjudge/mcp",
    "build",
  ]);
  log("api-client and MCP packages built");

  const raterMcp = await connectMcp({ baseUrl, token: raterToken, label: "rater" });
  mcpConnections.push(raterMcp);
  const adminMcp = await connectMcp({ baseUrl, token: adminToken, label: "admin" });
  mcpConnections.push(adminMcp);
  log("both stdio MCP clients connected");

  // Step 4 — participation chain (rater token).
  step("step 4/6: participation chain");
  const examStart = await callTool(raterMcp.client, "start_exam", {
    project_id: project.id,
  });
  const examTotal = examStart?.exam?.total;
  assert(
    examTotal === QUERIES.length,
    `expected exam size ${QUERIES.length}, got ${JSON.stringify(examStart)}`,
  );
  log(`start_exam → total=${examTotal}`);

  let examResult = null;
  for (let i = 0; i < examTotal + 3; i++) {
    const next = await callTool(raterMcp.client, "next_exam_question", {
      project_id: project.id,
    });
    if (next.question === null) {
      examResult = next.result;
      break;
    }
    const question = next.question;
    const queryText = question?.query?.text;
    const grade = gradesByQuery.get(queryText);
    assert(
      grade !== undefined,
      `no known golden grade for exam question: ${JSON.stringify(question)}`,
    );
    await callTool(raterMcp.client, "submit_exam_answer", {
      assignment_id: question.assignment_id,
      grade,
    });
    log(`exam answer submitted: "${queryText}" grade=${grade}`);
  }
  assert(examResult, "exam loop finished without a scored result");
  assert(
    examResult.passed === true,
    `expected exam to pass, got ${JSON.stringify(examResult)}`,
  );
  assert(
    examResult.correct === examResult.total,
    `expected all exam answers correct, got ${JSON.stringify(examResult)}`,
  );
  log(
    `exam passed: score=${examResult.score} correct=${examResult.correct}/${examResult.total}`,
  );

  const nextTask = await callTool(raterMcp.client, "next_task", {
    project_id: project.id,
  });
  assert(
    nextTask?.task,
    `next_task returned no task after qualification: ${JSON.stringify(nextTask)}`,
  );
  const taskAssignmentId = nextTask.task.assignment_id;
  log(`next_task → assignment=${taskAssignmentId}`);

  const submittedTask = await callTool(raterMcp.client, "submit_task", {
    assignment_id: taskAssignmentId,
    grade: 3,
  });
  log(`submit_task → ${submittedTask?.result ?? JSON.stringify(submittedTask)}`);

  const myAssignments = await callTool(raterMcp.client, "my_assignments", {
    project_id: project.id,
    limit: 100,
  });
  const assignmentRows = myAssignments?.assignments ?? [];
  const submittedRow = assignmentRows.find(
    (row) => row.assignment_id === taskAssignmentId && row.status === "submitted",
  );
  assert(
    submittedRow,
    `my_assignments does not contain the submitted assignment ${taskAssignmentId}: ${JSON.stringify(myAssignments)}`,
  );
  log(
    `my_assignments → ${assignmentRows.length} rows, submitted record ${taskAssignmentId} present`,
  );

  // Step 5 — analysis chain (admin token).
  step("step 5/6: analysis chain");
  const projects = await callTool(adminMcp.client, "list_projects");
  assert(
    Array.isArray(projects?.projects) &&
      projects.projects.some((p) => p.id === project.id),
    `list_projects did not include ${project.id}`,
  );
  log(`list_projects → ${projects.projects.length} project(s), target present`);

  const rounds = await callTool(adminMcp.client, "list_rounds", {
    project_id: project.id,
  });
  assert(
    Array.isArray(rounds?.rounds) && rounds.rounds.some((r) => r.id === roundId),
    `list_rounds did not include ${roundId}`,
  );
  log(`list_rounds → ${rounds.rounds.length} round(s), target present`);

  const metrics = await callTool(adminMcp.client, "get_round_metrics", {
    round_id: roundId,
  });
  assert(
    metrics?.overall !== null &&
      typeof metrics?.overall === "object" &&
      !Array.isArray(metrics.overall),
    `get_round_metrics response has no overall block: ${JSON.stringify(metrics).slice(0, 500)}`,
  );
  assert(metrics.round_id === roundId, `metrics round_id mismatch: ${metrics.round_id}`);
  log(
    `get_round_metrics → overall keys: ${Object.keys(metrics.overall).join(", ")}`,
  );
  log(`graded_pairs=${metrics.graded_pairs} total_pairs=${metrics.total_pairs}`);

  // Step 6 happens in the finally block.
  success = true;
  log("PASS — participation and analysis chains verified end-to-end");
} catch (error) {
  console.error(`\n[e2e:mcp] FAILED at ${currentStep}`);
  console.error(
    `[e2e:mcp] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  if (workerLog.length > 0) {
    console.error(`[e2e:mcp] --- worker log (tail) ---\n${tail(workerLog)}`);
  }
  for (const lines of mcpLogs) {
    if (lines.length > 0) {
      console.error(`[e2e:mcp] --- MCP stderr (tail) ---\n${tail(lines)}`);
    }
  }
  process.exitCode = 1;
} finally {
  step("step 6/6: cleanup");
  for (const connection of mcpConnections) {
    try {
      await connection.client.close();
    } catch {
      // already closed
    }
    try {
      await connection.transport.close();
    } catch {
      // already closed
    }
  }
  await killTree(worker);
  log("worker and MCP children terminated");

  if (success) {
    rmSync(PERSIST_DIR, { recursive: true, force: true });
    log(`removed isolated persist dir ${PERSIST_DIR}`);
  } else {
    log(`kept persist dir for debugging: ${PERSIST_DIR}`);
  }

  if (process.exitCode === 1) {
    log("e2e:mcp FAILED");
  } else {
    log("e2e:mcp OK");
  }
}
