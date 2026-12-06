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
 *   6. finish the round (a second qualified judge), then CLI smoke:
 *      config set → export metrics → baseline save → compare (pass) →
 *      tamper the snapshot upward → compare (expect exit 1);
 *   7. always kill the worker/MCP children and remove temp config dirs.
 *
 * SDK resolution: `@modelcontextprotocol/sdk` is a dependency of packages/mcp,
 * so this script resolves its client via createRequire() anchored at
 * packages/mcp/package.json. No root devDependency is added.
 *
 * Usage: pnpm e2e:mcp   (manual / pre-release only — not wired into CI or
 * `pnpm -r test`).
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * Runs the built `qj` bin with an isolated HOME/XDG config and without any
 * inherited QUERYJUDGE_* variables, so the config file is the only source.
 * Asserts the expected exit code (0 by default; 1 for a CI regression).
 */
function runCli(label, args, env, expectedStatus = 0) {
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== expectedStatus) {
    throw new Error(
      `${label} exited ${result.status ?? "signal"} (expected ${expectedStatus}):\n` +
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

/**
 * Deterministic grade for a pair task. Rank 1 gets 2 and rank 2 gets 3, so a
 * replay of the same recall list is not in ideal order and NDCG@10 is strictly
 * below 1 — the CLI tampered-snapshot check needs a round with headroom to
 * regress. Golden tasks use a placeholder rank of 1; their grade is irrelevant
 * to pairs and both grades avoid the low-grade reason requirement.
 */
function gradeForTask(task) {
  return task?.pair?.rank === 2 ? 3 : 2;
}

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
let cliHome = null;
const mcpConnections = [];
let success = false;

try {
  // Step 1 — local D1 migrations + real wrangler dev.
  step("step 1/7: local D1 migrations + wrangler dev");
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
  step("step 2/7: REST fixtures");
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
  step("step 3/7: build api-client + MCP, connect stdio clients");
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
  step("step 4/7: participation chain");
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

  const firstTaskGrade = gradeForTask(nextTask.task);
  const submittedTask = await callTool(raterMcp.client, "submit_task", {
    assignment_id: taskAssignmentId,
    grade: firstTaskGrade,
  });
  log(
    `submit_task → ${submittedTask?.result ?? JSON.stringify(submittedTask)} (grade=${firstTaskGrade})`,
  );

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
  step("step 5/7: analysis chain");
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

  // Step 6 — finish the round for baseline/compare, then CLI smoke.
  step("step 6/7: finish round + CLI baseline smoke");

  // baseline save/compare require status=done. The rater already holds one
  // vote; have the admin pass the same exam and fill the remaining pair slots,
  // submitting a deterministic grade per (query, rank).
  async function drainTasks(client, label) {
    let submitted = 0;
    for (let i = 0; i < 40; i++) {
      const next = await callTool(client, "next_task", { project_id: project.id });
      if (!next?.task) {
        if (next?.qualification) {
          log(`${label} stopped: qualification=${next.qualification}`);
        }
        break;
      }
      const grade = gradeForTask(next.task);
      await callTool(client, "submit_task", {
        assignment_id: next.task.assignment_id,
        grade,
      });
      submitted += 1;
      log(
        `${label} judged "${next.task.query?.text}" rank=${next.task.pair?.rank} grade=${grade}`,
      );
    }
    return submitted;
  }

  const raterSubmitted = await drainTasks(raterMcp.client, "rater");
  log(`rater finished ${raterSubmitted} more task(s)`);

  const adminExamStart = await callTool(adminMcp.client, "start_exam", {
    project_id: project.id,
  });
  const adminExamTotal = adminExamStart?.exam?.total;
  assert(
    adminExamTotal === QUERIES.length,
    `expected admin exam size ${QUERIES.length}, got ${JSON.stringify(adminExamStart)}`,
  );

  let adminExamResult = null;
  for (let i = 0; i < adminExamTotal + 3; i++) {
    const next = await callTool(adminMcp.client, "next_exam_question", {
      project_id: project.id,
    });
    if (next.question === null) {
      adminExamResult = next.result;
      break;
    }
    const queryText = next.question?.query?.text;
    const grade = gradesByQuery.get(queryText);
    assert(
      grade !== undefined,
      `no known golden grade for admin exam question: ${JSON.stringify(next.question)}`,
    );
    await callTool(adminMcp.client, "submit_exam_answer", {
      assignment_id: next.question.assignment_id,
      grade,
    });
  }
  assert(
    adminExamResult?.passed === true,
    `expected admin exam to pass, got ${JSON.stringify(adminExamResult)}`,
  );
  log(`admin exam passed: ${adminExamResult.correct}/${adminExamResult.total}`);

  const adminSubmitted = await drainTasks(adminMcp.client, "admin");
  log(`admin finished ${adminSubmitted} task(s)`);

  let finishedRound = null;
  const finishDeadline = Date.now() + 20_000;
  while (Date.now() < finishDeadline) {
    finishedRound = await admin.request("GET", `/api/rounds/${roundId}`);
    if (finishedRound?.status === "done") break;
    await sleep(250);
  }
  assert(
    finishedRound?.status === "done",
    `round ${roundId} did not reach done after completions (status ${finishedRound?.status})`,
  );
  log(`round ${roundId} is done`);

  // CLI smoke: config -> export metrics -> baseline save -> compare (pass) ->
  // tampered compare (fail).
  runSync("pnpm --filter @queryjudge/cli build", "pnpm", [
    "--filter",
    "@queryjudge/cli",
    "build",
  ]);
  log("CLI built");

  cliHome = mkdtempSync(join(tmpdir(), "qj-cli-home-"));
  const cliEnv = childEnv({
    CI: "1",
    HOME: cliHome,
    XDG_CONFIG_HOME: join(cliHome, ".config"),
  });
  // The developer shell may export QUERYJUDGE_*; the smoke test must prove the
  // config file works on its own.
  for (const key of Object.keys(cliEnv)) {
    if (key.startsWith("QUERYJUDGE_")) delete cliEnv[key];
  }

  const cli = join(ROOT, "packages", "cli", "dist", "index.js");
  const baselineFile = join(cliHome, "baseline.json");
  const externalBaselineFile = join(cliHome, "baseline-external.json");
  const tamperedFile = join(cliHome, "baseline-tampered.json");

  runCli(
    "qj config set",
    [cli, "config", "set", "--base-url", baseUrl, "--token", adminToken, "--api-prefix", "/v1"],
    cliEnv,
  );
  const reportedConfigPath = runCli(
    "qj config path",
    [cli, "config", "path"],
    cliEnv,
  ).stdout.trim();
  const expectedConfigPath = join(cliHome, ".config", "queryjudge", "config.json");
  assert(
    reportedConfigPath === expectedConfigPath,
    `qj config path escaped the temp home: ${reportedConfigPath} (expected ${expectedConfigPath})`,
  );
  log(`qj config set wrote an isolated config file at ${reportedConfigPath}`);

  const metricsExport = runCli(
    "qj export metrics",
    [cli, "export", "metrics", roundId, "--json"],
    cliEnv,
  );
  const cliMetrics = JSON.parse(metricsExport.stdout);
  assert(
    cliMetrics.round_id === roundId,
    `qj export metrics round_id mismatch: ${cliMetrics.round_id}`,
  );
  assert(
    typeof cliMetrics.overall?.ndcg?.["10"] === "number",
    `qj export metrics has no overall NDCG@10: ${metricsExport.stdout.slice(0, 500)}`,
  );
  log(`qj export metrics → overall NDCG@10 ${cliMetrics.overall.ndcg["10"]}`);

  runCli(
    "qj baseline save",
    [cli, "baseline", "save", roundId, "-o", baselineFile],
    cliEnv,
  );
  const baseline = JSON.parse(readFileSync(baselineFile, "utf8"));
  assert(
    baseline.format === "queryjudge.baseline/v1",
    `baseline format mismatch: ${baseline.format}`,
  );
  assert(baseline.round_id === roundId, `baseline round_id mismatch: ${baseline.round_id}`);
  assert(
    baseline.round_status === "done",
    `baseline round_status mismatch: ${baseline.round_status}`,
  );
  assert(
    typeof baseline.overall_ndcg_at_k === "number" &&
      baseline.overall_ndcg_at_k < 1,
    `expected a baseline below 1.0 to leave regression headroom, got ${baseline.overall_ndcg_at_k}`,
  );
  log(
    `qj baseline save → ${baseline.per_query.length} query row(s), overall ${baseline.overall_ndcg_at_k}`,
  );

  // A round cannot be compared with a snapshot of itself. Simulate a baseline
  // captured elsewhere by copying the snapshot under a distinct round id; the
  // metrics stay identical, so the comparison must pass.
  const externalBaseline = { ...baseline, round_id: "e2e-external-baseline" };
  writeFileSync(
    externalBaselineFile,
    `${JSON.stringify(externalBaseline, null, 2)}\n`,
  );

  const passResult = runCli(
    "qj compare (pass)",
    [cli, "compare", roundId, "--baseline", externalBaselineFile],
    cliEnv,
  );
  assert(
    passResult.stdout.includes("conclusion: pass"),
    `qj compare against the untampered baseline did not pass:\n${passResult.stdout}`,
  );
  log("qj compare → pass (exit 0)");

  // Raise the snapshot's overall NDCG to 1.0: the current round now looks like
  // a >max-drop regression and compare must exit 1.
  writeFileSync(
    tamperedFile,
    `${JSON.stringify({ ...externalBaseline, overall_ndcg_at_k: 1 }, null, 2)}\n`,
  );
  const failResult = runCli(
    "qj compare (tampered)",
    [cli, "compare", roundId, "--baseline", tamperedFile],
    cliEnv,
    1,
  );
  assert(
    failResult.stdout.includes("conclusion: fail"),
    `qj compare against the tampered baseline did not fail:\n${failResult.stdout}`,
  );
  log("qj compare → fail (exit 1) on the tampered snapshot");

  success = true;
  log("PASS — participation, analysis, and CLI baseline chains verified end-to-end");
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
  step("step 7/7: cleanup");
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

  // Always remove the CLI config dir: it contains the admin token.
  if (cliHome !== null) {
    rmSync(cliHome, { recursive: true, force: true });
    log(`removed isolated CLI home ${cliHome}`);
  }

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
