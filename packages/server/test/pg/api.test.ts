import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@queryjudge/core/db/schema";
import {
  migratePgDatabase,
  openPgDatabase,
  type PgDatabase,
} from "../../src/db/postgres";
import { loadConfig, type ServerConfig } from "../../src/config";
import { startServer, type RunningServer } from "../../src/runtime/bootstrap";
import { openPg } from "../../src/runtime/open-pg";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const MIGRATIONS = join(ROOT, "packages/core/drizzle-pg");

const PG_URL = process.env.PG_TEST_URL;
if (!PG_URL) {
  throw new Error("PG_TEST_URL is required for the PG HTTP suite");
}

const schemaName = `api_${randomUUID().replaceAll("-", "")}`;
const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "password123";

const INDEX_HTML = '<!doctype html><html><body><div id="app"></div></body></html>';

interface QueryRow {
  id: string;
  text: string;
}

interface TaskBody {
  assignment_id: string;
  pair: { id: string; rank: number };
  query: { text: string };
  product: {
    title: string | null;
    category: string | null;
    image_url: string | null;
    price: string | null;
    attrs: Record<string, unknown> | null;
  };
  grading: { levels: number };
}

interface MetricsBody {
  round_id: string;
  status: string;
  graded_pairs: number;
  total_pairs: number;
  ks: number[];
  overall: {
    ndcg: Record<string, number | null>;
    precision: Record<string, number | null>;
    mrr: Record<string, number | null>;
  };
  coverage: {
    reused: number;
    human_agreed: number;
    human_llm: number;
    llm: number;
    arbitration: number;
    resample_overturns: number;
  };
  per_query?: Array<{
    query_id: string;
    query_text: string;
    ndcg: Record<string, number>;
  }>;
}

let dir = "";
let server: RunningServer | undefined;
let admin: Client | undefined;
let seed: PgDatabase | undefined;
let seedDb: PgDatabase["db"];
let baseUrl = "";
let adminCookie = "";
let adminUserId = "";
let adminTenantId = "";
let registerStatus = 0;
let loginStatus = 0;

let mainProjectId = "";
let mainRoundId = "";
let mainQueryByText = new Map<string, string>();
let raterCookie = "";

beforeAll(async () => {
  admin = new Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${quoteIdent(schemaName)}`);

  // The suite owns its schema and its migration ledger. The server opener must
  // use the SAME migrations schema; otherwise its ledger is global and a fresh
  // suite schema looks already-migrated (or its migrations collide).
  seed = openPgDatabase(searchPathUrl(PG_URL, schemaName), { poolSize: 4 });
  seedDb = seed.db;
  await migratePgDatabase(seed.pool, MIGRATIONS, { migrationsSchema: schemaName });

  dir = mkdtempSync(join(tmpdir(), "qj-pg-api-"));
  const staticDir = join(dir, "public");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), INDEX_HTML);

  const config: ServerConfig = {
    ...loadConfig({
      PORT: "0",
      HOST: "127.0.0.1",
      DATABASE_URL: searchPathUrl(PG_URL, schemaName),
      DATABASE_POOL_SIZE: "25",
      MASTER_KEY: "pg-http-master-key",
      CREDENTIAL_KEY: "pg-http-credential-key",
      STATIC_DIR: staticDir,
      DEMO_MODE: "false",
      COOKIE_SECURE: "false",
    }),
    port: 0,
    pgMigrationsDir: MIGRATIONS,
    pgMigrationsSchema: schemaName,
  };
  server = await startServer(config, openPg);
  baseUrl = server.url;

  const registered = await post("/v1/auth/register", {
    email: ADMIN_EMAIL,
    name: "PG Admin",
    password: ADMIN_PASSWORD,
  }, null);
  registerStatus = registered.status;
  expect(registerStatus).toBe(200);

  const loggedIn = await post("/v1/auth/login", {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
  }, null);
  loginStatus = loggedIn.status;
  expect(loginStatus).toBe(200);
  adminCookie = cookieOf(loggedIn);

  const [adminRow] = await seedDb
    .select({ id: schema.users.id, tenantId: schema.users.tenantId })
    .from(schema.users)
    .where(eq(schema.users.email, ADMIN_EMAIL));
  expect(adminRow).toBeDefined();
  adminUserId = adminRow!.id;
  adminTenantId = adminRow!.tenantId;
});

afterAll(async () => {
  try {
    if (server) await server.close();
  } finally {
    try {
      if (seed) await seed.pool.end();
    } finally {
      try {
        if (admin) {
          try {
            await admin.query(
              `DROP SCHEMA IF EXISTS ${quoteIdent(schemaName)} CASCADE`,
            );
          } finally {
            await admin.end();
          }
        }
      } finally {
        if (dir !== "") rmSync(dir, { recursive: true, force: true });
        server = undefined;
        seed = undefined;
        admin = undefined;
      }
    }
  }
});

describe("postgres http api", () => {
  it("bootstraps the first admin and serves the logged-in session", async () => {
    expect(registerStatus).toBe(200);
    expect(loginStatus).toBe(200);

    const setup = await request("/v1/setup/status", {}, null);
    expect(setup.status).toBe(200);
    expect(await jsonOf<{ needsSetup: boolean }>(setup)).toEqual({
      needsSetup: false,
    });

    const me = await request("/v1/auth/me");
    expect(me.status).toBe(200);
    const body = await jsonOf<{ user: { email: string; roles: string[] } }>(me);
    expect(body.user.email).toBe(ADMIN_EMAIL);
    expect(body.user.roles).toContain("tenant_admin");
  });

  it("runs the full human-judging flow and exposes per-query metrics", async () => {
    mainProjectId = await createProject("pg flow");

    // The exam probe below needs one active golden task; pin the in-task mix
    // ratio to zero so the probe can never replace a real pair task.
    const patched = await request(`/v1/projects/${mainProjectId}`, {
      method: "PATCH",
      body: JSON.stringify({ qcConfig: { goldenMixRatio: 0 } }),
    });
    expect(patched.status).toBe(200);

    const queries = await importQueries(mainProjectId, [
      { text: "iphone 15", frequency: 100 },
      { text: "running shoes", frequency: 1 },
    ]);
    mainQueryByText = new Map(queries.map((row) => [row.text, row.id]));
    const iphone = mainQueryByText.get("iphone 15");
    expect(iphone).toBeDefined();

    mainRoundId = await createRound(mainProjectId, "main");
    await importResults(mainRoundId, [
      result("iphone 15", "m-q1-p1", 1),
      result("iphone 15", "m-q1-p2", 2),
      result("iphone 15", "m-q1-p3", 3),
      result("iphone 15", "m-q1-p4", 4),
      result("running shoes", "m-q2-p1", 1),
      result("running shoes", "m-q2-p2", 2),
    ]);
    await startRound(mainRoundId);

    // Qualify the admin through the real exam flow. The golden task's product
    // intentionally has no snapshot: the exam contract accepts a null product.
    await createGoldenTask(mainProjectId, iphone!, "exam-product");
    await passExam(mainProjectId, adminCookie);

    const invited = await post("/v1/members", {
      email: "rater@example.com",
      name: "PG Rater",
      role: "rater",
    });
    expect(invited.status).toBe(201);
    const { initialPassword } = await jsonOf<{ initialPassword: string }>(invited);
    const raterLogin = await post("/v1/auth/login", {
      email: "rater@example.com",
      password: initialPassword,
    }, null);
    expect(raterLogin.status).toBe(200);
    raterCookie = cookieOf(raterLogin);
    await passExam(mainProjectId, raterCookie);

    // Two independent raters finalize all six pairs through tasks/next.
    expect(await drainTasks(mainProjectId, adminCookie)).toBe(6);
    expect(await drainTasks(mainProjectId, raterCookie)).toBe(6);

    const round = await request(`/v1/rounds/${mainRoundId}`);
    expect(round.status).toBe(200);
    expect(await jsonOf<{ status: string }>(round)).toMatchObject({
      status: "done",
    });

    const metrics = await request(
      `/v1/rounds/${mainRoundId}/metrics?k=5&per_query=1`,
    );
    expect(metrics.status).toBe(200);
    const body = await jsonOf<MetricsBody>(metrics);

    expect(body.round_id).toBe(mainRoundId);
    expect(body.status).toBe("done");
    expect(body.graded_pairs).toBe(6);
    expect(body.total_pairs).toBe(6);
    expect(body.ks).toEqual([5]);
    expect(body.overall.ndcg["5"]).toBeCloseTo(0.9484152785228392, 10);
    expect(body.overall.precision["5"]).toBeCloseTo(0.5, 10);
    expect(body.overall.mrr["5"]).toBeCloseTo(0.995049504950495, 10);
    expect(body.coverage).toEqual({
      reused: 0,
      human_agreed: 6,
      human_llm: 0,
      llm: 0,
      arbitration: 0,
      resample_overturns: 0,
    });
    expect(body.per_query).toHaveLength(2);
    expect(body.per_query).toEqual(
      expect.arrayContaining([
        {
          query_id: mainQueryByText.get("iphone 15"),
          query_text: "iphone 15",
          ndcg: { "5": 0.9508013338940989 },
        },
        {
          query_id: mainQueryByText.get("running shoes"),
          query_text: "running shoes",
          ndcg: { "5": 0.7098097413968655 },
        },
      ]),
    );
  }, 60_000);

  it("exports the finished project through the pg export path", async () => {
    const res = await request(`/v1/projects/${mainProjectId}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");

    const names = tarEntryNames(await gunzip(await res.arrayBuffer()));
    expect(names).toContain("manifest.json");
    expect(names).toContain("jsonl/queries.jsonl");
    expect(names).toContain("jsonl/pairs.jsonl");
    expect(names).toContain("jsonl/judgments.jsonl");
  });

  it("returns 409 for a duplicate email and keeps invites idempotent", async () => {
    const email = `duplicate-${randomUUID()}@example.com`;
    const invite = () =>
      post("/v1/members", { email, name: "Duplicate", role: "rater" });

    const [first, second] = await Promise.all([invite(), invite()]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);

    const third = await invite();
    expect(third.status).toBe(409);
    expect(await jsonOf(third)).toEqual({ error: "email_taken" });

    const members = await request("/v1/members");
    expect(members.status).toBe(200);
    const body = await jsonOf<{
      members: Array<{ email: string; roles: string[] }>;
    }>(members);
    const matching = body.members.filter((member) => member.email === email);
    expect(matching).toHaveLength(1);
    expect(matching[0]!.roles).toEqual(["rater"]);
  }, 30_000);

  it("enforces the API token cap under concurrency", async () => {
    // Warm every pooled connection so the race below runs on real parallelism
    // instead of racing TCP handshakes.
    await Promise.all(
      Array.from({ length: 25 }, () => request("/v1/setup/status", {}, null)),
    );

    const results = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        post("/v1/tokens", { name: `pg-token-${index}` }),
      ),
    );
    expect(results.filter((res) => res.status === 201)).toHaveLength(20);
    expect(results.filter((res) => res.status === 409)).toHaveLength(5);
    for (const res of results.filter((candidate) => candidate.status === 409)) {
      expect(await jsonOf(res)).toEqual({ error: "token_limit_reached" });
    }

    const list = await request("/v1/tokens");
    expect(list.status).toBe(200);
    expect((await jsonOf<{ tokens: unknown[] }>(list)).tokens).toHaveLength(20);
  }, 60_000);

  it("orders Chinese names and query texts like SQLite", async () => {
    const projectId = await createProject("pg ordering");
    const roundId = await createRound(projectId, "ordering round");

    // C sorts uppercase ASCII before lowercase ("Banana" < "apple"), while a
    // linguistic locale (en_US) sorts them the other way. ASCII also sorts
    // before the Han characters. Seed both tables in a deliberately
    // non-sorted order so a dropped ORDER BY cannot pass by insertion order.
    const queryTexts = ["Banana", "apple", "包包", "帽子", "鞋子"];
    const seedQueryTexts = ["鞋子", "apple", "帽子", "Banana", "包包"];
    const queries = await importQueries(projectId, seedQueryTexts);
    const queryByName = new Map(queries.map((row) => [row.text, row.id]));

    const names = ["Banana", "apple", "张三", "李四", "王五"];
    const seedNames = ["王五", "apple", "张三", "Banana", "李四"];
    expect(cOrder(seedNames)).toEqual(names);
    expect(cOrder(seedQueryTexts)).toEqual(queryTexts);
    expect(seedNames).not.toEqual(names);
    expect(seedQueryTexts).not.toEqual(queryTexts);

    const userIdByName = new Map(seedNames.map((name) => [name, randomUUID()]));
    await seedDb.unitOfWork((tx) => [
      tx.insert(schema.users).values(
        seedNames.map((name, index) => ({
          id: userIdByName.get(name)!,
          tenantId: adminTenantId,
          email: `order-${index}-${randomUUID()}@example.com`,
          name,
          passwordHash: "unused",
        })),
      ),
      tx.insert(schema.raterQualifications).values(
        seedNames.map((name) => ({
          id: randomUUID(),
          projectId,
          userId: userIdByName.get(name)!,
          status: "suspended" as const,
          suspendedAt: new Date(),
          suspendReason: `ordering-${name}`,
        })),
      ),
      tx.insert(schema.goldLabels).values(
        seedQueryTexts.map((text, index) => ({
          id: randomUUID(),
          projectId,
          queryId: queryByName.get(text)!,
          productId: `product-${index}`,
          grade: 2,
          source: "human",
          version: 1,
          active: 1,
        })),
      ),
    ]);

    const qc = await request(`/v1/rounds/${roundId}/qc`);
    expect(qc.status).toBe(200);
    const qcBody = await jsonOf<{
      suspendedRaters: Array<{ name: string }>;
    }>(qc);
    expect(qcBody.suspendedRaters.map((rater) => rater.name)).toEqual(names);

    const csv = await request(`/v1/projects/${projectId}/labels.csv`);
    expect(csv.status).toBe(200);
    const csvBody = (await csv.text()).replace(/^\uFEFF/, "");
    const lines = csvBody.trimEnd().split("\n").slice(1);
    expect(lines.map((line) => line.split(",")[0])).toEqual(queryTexts);
  });

  it("selects the same latest snapshot when timestamps tie", async () => {
    const projectId = await createProject("pg snapshot tie");
    const [query] = await importQueries(projectId, ["snapshot query"]);
    await createGoldenTask(projectId, query!.id, "tie-product");

    const capturedAt = new Date("2026-12-06T10:00:00.000Z");
    await seedDb.unitOfWork((tx) => [
      tx.insert(schema.productSnapshots).values({
        id: "tie-snapshot-a",
        projectId,
        productId: "tie-product",
        title: "tie first",
        fingerprint: "fp-tie-a",
        capturedAt,
      }),
      tx.insert(schema.productSnapshots).values({
        id: "tie-snapshot-b",
        projectId,
        productId: "tie-product",
        title: "tie second",
        fingerprint: "fp-tie-b",
        capturedAt,
      }),
    ]);

    // The shared (captured_at DESC, id DESC) rule must pick the greater id.
    const expected = await seedDb.allSql<{ title: string }>(sql`
      SELECT title FROM product_snapshots
      WHERE project_id = ${projectId} AND product_id = 'tie-product'
      ORDER BY captured_at DESC, id DESC
      LIMIT 1
    `);
    expect(expected[0]!.title).toBe("tie second");

    const started = await post(`/v1/projects/${projectId}/exam/start`, undefined);
    expect([200, 201]).toContain(started.status);
    const next = await request(`/v1/projects/${projectId}/exam/next`);
    expect(next.status).toBe(200);
    const body = await jsonOf<{
      question: { product: { title: string } | null } | null;
    }>(next);
    expect(body.question).not.toBeNull();
    expect(body.question!.product!.title).toBe(expected[0]!.title);
  });

  it("keeps duplicate claims, resamples, and arbitrations idempotent", async () => {
    // --- duplicate claim + duplicate submission ---------------------------
    const { assignmentId, fixture: claimFixture } =
      await exerciseDuplicateClaim();
    const assignmentRows = await seedDb.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM assignments
      WHERE pair_id = ${claimFixture.pairId} AND user_id = ${adminUserId}
    `);
    expect(assignmentRows[0]!.count).toBe(1);

    const [submitted, duplicate] = await Promise.all([
      submitTask(assignmentId, 2, adminCookie),
      submitTask(assignmentId, 2, adminCookie),
    ]);
    expect([submitted.status, duplicate.status].sort()).toEqual([200, 409]);
    const loser = [submitted, duplicate].find((res) => res.status === 409)!;
    expect(await jsonOf(loser)).toEqual({ error: "already_submitted" });
    const judgmentRows = await seedDb.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM judgments
      WHERE assignment_id = ${assignmentId}
    `);
    expect(judgmentRows[0]!.count).toBe(1);

    // --- resample: one wave, then duplicate submission --------------------
    const resamplerEmail = `resampler-${randomUUID()}@example.com`;
    const resamplerInvite = await post("/v1/members", {
      email: resamplerEmail,
      name: "PG Resampler",
      role: "rater",
    });
    expect(resamplerInvite.status).toBe(201);
    const { initialPassword: resamplerPassword } =
      await jsonOf<{ initialPassword: string }>(resamplerInvite);
    const resamplerLogin = await post("/v1/auth/login", {
      email: resamplerEmail,
      password: resamplerPassword,
    }, null);
    expect(resamplerLogin.status).toBe(200);
    const resamplerCookie = cookieOf(resamplerLogin);
    await passExam(mainProjectId, resamplerCookie);

    const firstWave = await post(`/v1/rounds/${mainRoundId}/resample`, undefined);
    expect(firstWave.status).toBe(200);
    const wave = await jsonOf<{
      sampled: number;
      skipped: number;
      already_in_progress?: boolean;
    }>(firstWave);
    expect(wave.sampled).toBeGreaterThanOrEqual(1);
    expect(wave.already_in_progress).toBeUndefined();

    const secondWave = await post(`/v1/rounds/${mainRoundId}/resample`, undefined);
    expect(secondWave.status).toBe(200);
    expect(await jsonOf(secondWave)).toEqual({
      sampled: 0,
      skipped: 0,
      already_in_progress: true,
    });

    const resampleTaskResponse = await request(
      `/v1/projects/${mainProjectId}/tasks/next`,
      {},
      resamplerCookie,
    );
    expect(resampleTaskResponse.status).toBe(200);
    const resampleBody = await jsonOf<{ task: TaskBody | null }>(
      resampleTaskResponse,
    );
    expect(resampleBody.task).not.toBeNull();
    const resampleTask = resampleBody.task!;
    const originalGrade = gradeOf(
      resampleTask.query.text,
      resampleTask.pair.rank,
    );
    const resampleResponses = await Promise.all([
      submitTask(resampleTask.assignment_id, originalGrade, resamplerCookie),
      submitTask(resampleTask.assignment_id, originalGrade, resamplerCookie),
    ]);
    expect(
      resampleResponses.map((res) => res.status).sort(),
    ).toEqual([200, 409]);
    const resampleLoser = resampleResponses.find(
      (res) => res.status === 409,
    )!;
    expect(await jsonOf(resampleLoser)).toEqual({ error: "already_submitted" });
    const resampleRows = await seedDb.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM judgments
      WHERE assignment_id = ${resampleTask.assignment_id}
        AND source = 'resample'
    `);
    expect(resampleRows[0]!.count).toBe(1);

    // --- arbitration: duplicate concurrent verdict ------------------------
    const judgeA = randomUUID();
    const judgeB = randomUUID();
    const arbitrationFixture = await seedProjectRound("pg arbitration", {
      status: "arbitration",
      roundStatus: "arbitrating",
      judges: [judgeA, judgeB],
    });

    const verdicts = await Promise.all([
      post(`/v1/arbitration/${arbitrationFixture.pairId}/submit`, {
        grade: 2,
        reason: "pg arbitration",
      }),
      post(`/v1/arbitration/${arbitrationFixture.pairId}/submit`, {
        grade: 2,
        reason: "pg arbitration",
      }),
    ]);
    expect(verdicts.map((res) => res.status).sort()).toEqual([200, 409]);
    const winner = verdicts.find((res) => res.status === 200)!;
    expect(await jsonOf(winner)).toEqual({ result: "arbitrated" });
    const arbitrationLoser = verdicts.find((res) => res.status === 409)!;
    expect(await jsonOf(arbitrationLoser)).toEqual({
      error: "not_arbitration",
    });

    const activeArbitrations = await seedDb.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM arbitrations
      WHERE pair_id = ${arbitrationFixture.pairId} AND active = 1
    `);
    expect(activeArbitrations[0]!.count).toBe(1);
    const arbitrationJudgments = await seedDb.allSql<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM judgments
      WHERE pair_id = ${arbitrationFixture.pairId}
        AND source = 'arbitration'
    `);
    expect(arbitrationJudgments[0]!.count).toBe(1);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function request(
  path: string,
  init: RequestInit = {},
  cookie: string | null = adminCookie,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (cookie !== null && cookie !== "") headers.set("cookie", cookie);
  return fetch(`${baseUrl}${path}`, { ...init, headers });
}

function post(
  path: string,
  body: unknown,
  cookie: string | null = adminCookie,
): Promise<Response> {
  return request(
    path,
    {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    cookie,
  );
}

async function jsonOf<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function cookieOf(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0]!;
}

async function createProject(name: string): Promise<string> {
  const res = await post("/v1/projects", { name });
  expect(res.status).toBe(201);
  return (await jsonOf<{ id: string }>(res)).id;
}

interface QueryImportRow {
  text: string;
  category?: string;
  queryType?: string;
  frequency?: number;
}

async function importQueries(
  projectId: string,
  rows: Array<string | QueryImportRow>,
): Promise<QueryRow[]> {
  const content = rows
    .map((row) => JSON.stringify(typeof row === "string" ? { text: row } : row))
    .join("\n");
  const imported = await post(`/v1/projects/${projectId}/queries/import`, {
    format: "jsonl",
    content,
  });
  expect(imported.status).toBe(201);

  const list = await request(`/v1/projects/${projectId}/queries?limit=100`);
  expect(list.status).toBe(200);
  return (await jsonOf<{ queries: QueryRow[] }>(list)).queries;
}

async function createRound(projectId: string, name: string): Promise<string> {
  const res = await post(`/v1/projects/${projectId}/rounds`, { name });
  expect(res.status).toBe(201);
  return (await jsonOf<{ round: { id: string } }>(res)).round.id;
}

interface ResultRow {
  query: string;
  product_id: string;
  title: string;
  rank: number;
}

function result(query: string, productId: string, rank: number): ResultRow {
  return {
    query,
    product_id: productId,
    title: `Product ${productId}`,
    rank,
  };
}

async function importResults(
  roundId: string,
  rows: ResultRow[],
): Promise<void> {
  const res = await post(`/v1/rounds/${roundId}/import-results`, {
    format: "jsonl",
    content: rows.map((row) => JSON.stringify(row)).join("\n"),
  });
  expect(res.status).toBe(201);
}

async function startRound(roundId: string): Promise<void> {
  const res = await post(`/v1/rounds/${roundId}/start`, undefined);
  expect(res.status).toBe(200);
}

async function createGoldenTask(
  projectId: string,
  queryId: string,
  productId: string,
): Promise<void> {
  const res = await post(`/v1/projects/${projectId}/golden-tasks`, {
    query_id: queryId,
    product_id: productId,
    grade: 3,
    rationale: "pg exam probe",
  });
  expect(res.status).toBe(201);
}

async function passExam(projectId: string, cookie: string): Promise<void> {
  const started = await post(
    `/v1/projects/${projectId}/exam/start`,
    undefined,
    cookie,
  );
  expect([200, 201]).toContain(started.status);

  for (let step = 0; step < 10; step += 1) {
    const next = await request(
      `/v1/projects/${projectId}/exam/next`,
      {},
      cookie,
    );
    expect(next.status).toBe(200);
    const body = await jsonOf<{
      question: { assignment_id: string } | null;
      result: { score: number; passed: boolean; total: number; correct: number } | null;
    }>(next);

    if (body.question !== null) {
      const submitted = await post(
        `/v1/exam/${body.question.assignment_id}/submit`,
        { grade: 3 },
        cookie,
      );
      expect(submitted.status).toBe(200);
      expect(await jsonOf(submitted)).toEqual({ result: "recorded" });
      continue;
    }

    expect(body.result).not.toBeNull();
    expect(body.result!.passed).toBe(true);
    return;
  }

  throw new Error("exam did not finish within 10 questions");
}

async function drainTasks(projectId: string, cookie: string): Promise<number> {
  let submitted = 0;
  for (let step = 0; step < 30; step += 1) {
    const res = await request(
      `/v1/projects/${projectId}/tasks/next`,
      {},
      cookie,
    );
    expect(res.status).toBe(200);
    const body = await jsonOf<{
      task: TaskBody | null;
      qualification?: string;
    }>(res);

    if (body.task === null) {
      expect(body.qualification).toBeUndefined();
      return submitted;
    }

    const task = body.task;
    const grade = gradeOf(task.query.text, task.pair.rank);
    const response = await submitTask(task.assignment_id, grade, cookie);
    expect(response.status).toBe(200);
    const result = await jsonOf<{ result: string }>(response);
    expect(["recorded", "agreed"]).toContain(result.result);
    submitted += 1;
  }

  throw new Error("task drain did not finish within 30 tasks");
}

function submitTask(
  assignmentId: string,
  grade: number,
  cookie: string,
): Promise<Response> {
  const body = grade < 2
    ? { grade, reason: `pg flow grade ${grade}` }
    : { grade };
  return post(`/v1/tasks/${assignmentId}/submit`, body, cookie);
}

function gradeOf(queryText: string, rank: number): number {
  if (queryText === "iphone 15") {
    return [3, 0, 2, 1][rank - 1]!;
  }
  if (queryText === "running shoes") {
    return [1, 3][rank - 1]!;
  }
  throw new Error(`no grade fixture for query ${JSON.stringify(queryText)}`);
}

// ---------------------------------------------------------------------------
// Direct PG fixtures (only for state no HTTP endpoint can produce)
// ---------------------------------------------------------------------------

interface SeededRound {
  projectId: string;
  roundId: string;
  queryId: string;
  snapshotId: string;
  pairId: string;
}

async function seedProjectRound(
  name: string,
  options: {
    status?: "pending" | "arbitration";
    roundStatus?: "rating" | "arbitrating";
    judges?: string[];
  } = {},
): Promise<SeededRound> {
  const projectId = randomUUID();
  const queryId = randomUUID();
  const roundId = randomUUID();
  const snapshotId = randomUUID();
  const pairId = randomUUID();
  const status = options.status ?? "pending";
  const judges = options.judges ?? [];

  await seedDb.unitOfWork((tx) => [
    tx.insert(schema.projects).values({
      id: projectId,
      tenantId: adminTenantId,
      name,
    }),
    tx.insert(schema.queries).values({
      id: queryId,
      projectId,
      text: `${name} query`,
      hash: randomUUID(),
    }),
    tx.insert(schema.evalRounds).values({
      id: roundId,
      projectId,
      name: `${name} round`,
      status: options.roundStatus ?? "rating",
    }),
    tx.insert(schema.productSnapshots).values({
      id: snapshotId,
      projectId,
      productId: `${name}-product`,
      title: `${name} product`,
      fingerprint: randomUUID(),
    }),
    tx.insert(schema.pairs).values({
      id: pairId,
      roundId,
      queryId,
      productId: `${name}-product`,
      snapshotId,
      rank: 1,
      status,
    }),
    ...(judges.length === 0
      ? []
      : [
          tx.insert(schema.users).values(
            judges.map((id, index) => ({
              id,
              tenantId: adminTenantId,
              email: `arbitration-judge-${index}-${id}@example.com`,
              name: `Arbitration Judge ${index}`,
              passwordHash: "unused",
            })),
          ),
          tx.insert(schema.judgments).values(
            judges.map((judgeId, index) => ({
              id: randomUUID(),
              pairId,
              source: "human" as const,
              grade: index === 0 ? 3 : 1,
              judgeId,
            })),
          ),
        ]),
  ]);

  return { projectId, roundId, queryId, snapshotId, pairId };
}

/**
 * Races two task claims on one pair and returns the shared assignment. Both
 * requests must pick the pair before either INSERT commits; the loser then
 * hits the (pair_id, user_id) unique index and the route reselects the
 * winner's row. If one request's candidate read happens after the other's
 * commit, it correctly returns `{ task: null }` without exercising that
 * reselect branch, so retry on a fresh pair until the branch is observed.
 */
async function exerciseDuplicateClaim(): Promise<{
  assignmentId: string;
  fixture: SeededRound;
}> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const fixture = await seedProjectRound(`pg duplicate claim ${attempt}`);
    await seedDb.insert(schema.raterQualifications).values({
      id: randomUUID(),
      projectId: fixture.projectId,
      userId: adminUserId,
      status: "qualified",
      examScore: 1,
      qualifiedAt: new Date(),
    });

    const responses = await Promise.all([
      request(`/v1/projects/${fixture.projectId}/tasks/next`),
      request(`/v1/projects/${fixture.projectId}/tasks/next`),
    ]);
    expect(responses.map((res) => res.status)).toEqual([200, 200]);
    const claims = await Promise.all(
      responses.map((res) => jsonOf<{ task: TaskBody | null }>(res)),
    );
    expect(claims).toHaveLength(2);

    const firstTask = claims[0]!.task;
    const secondTask = claims[1]!.task;
    if (firstTask === null || secondTask === null) continue;

    // Both claims carry the same assignment: the loser reselected the row
    // created by the winner instead of creating a second assignment.
    expect(firstTask.assignment_id).toBe(secondTask.assignment_id);
    return { assignmentId: firstTask.assignment_id, fixture };
  }

  throw new Error("duplicate-claim race never exercised the reselect branch");
}

// ---------------------------------------------------------------------------
// Byte-order helpers (SQLite BINARY == Postgres C collation)
// ---------------------------------------------------------------------------

function cOrder(values: string[]): string[] {
  return [...values].sort((a, b) =>
    Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")),
  );
}

async function gunzip(data: ArrayBuffer): Promise<Uint8Array> {
  const stream = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function tarEntryNames(tar: Uint8Array): string[] {
  const decoder = new TextDecoder();
  const names: string[] = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/s, "");
    const sizeText = decoder
      .decode(header.subarray(124, 136))
      .replace(/\0.*$/s, "")
      .trim();
    const size = sizeText === "" ? 0 : Number.parseInt(sizeText, 8);
    names.push(name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

function quoteIdent(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function searchPathUrl(url: string, schema: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c search_path=${schema}`);
  return parsed.toString();
}
