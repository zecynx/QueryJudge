import { SELF, applyD1Migrations, env, createDb } from "./helpers";
import type { Env } from "./helpers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session";
import { memberships, tenants, users, type MembershipRole } from "../src/db/schema";
import { normalizeQueryRow, parseDelimited } from "../src/judging/parse";

const BASE = "http://example.com";
const FIVE_MB = 5 * 1024 * 1024;

const CSV_CONTENT = `text,category,queryType,frequency
iphone 15 手机壳,electronics,product,100
"红色,大码 T恤",fashion,product,50
"第一行
第二行",home,explore,10
iphone 15 手机壳,electronics,product,100
,electronics,product,5
`;

const JSONL_CONTENT = `{"text":"耐克 跑鞋","category":"sports","queryType":"product","frequency":20}
{"text":"耐克 跑鞋","category":"sports","queryType":"product","frequency":20}
{"text":"   ","category":"ghost"}

{"text":"咖啡机","query_type":"appliance","frequency":"7"}
`;

async function fetchQueries(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  return SELF.fetch(`${BASE}/api/projects/${projectId}/queries${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

function importQueries(cookie: string, body: unknown): Promise<Response> {
  return fetchQueries("/import", {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
}

let projectId = "";
let adminCookie: string;
let raterCookie: string;
let otherTenantCookie: string;

async function makeUser(
  email: string,
  role: MembershipRole,
  tenantId: string,
): Promise<string> {
  const db = createDb(env as Env);
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId,
    email,
    name: email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId,
    role,
  });
  const token = await createSession(env.SESSIONS, { userId, tenantId });
  return `re_session=${token}`;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

  const res = await SELF.fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
    }),
  });
  expect(res.status).toBe(200);
  adminCookie = res.headers.get("set-cookie")!.split(";")[0];

  const db = createDb(env as Env);
  const adminRows = await db
    .select({ tenantId: users.tenantId })
    .from(users)
    .where(eq(users.email, "admin@example.com"));
  const tenantId = adminRows[0].tenantId;

  const created = await SELF.fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ name: "query-import-target" }),
  });
  expect(created.status).toBe(201);
  projectId = ((await created.json()) as { id: string }).id;

  raterCookie = await makeUser("rater@example.com", "rater", tenantId);

  const otherTenantId = crypto.randomUUID();
  await db.insert(tenants).values({ id: otherTenantId, name: "Other Tenant" });
  otherTenantCookie = await makeUser("other@example.com", "tenant_admin", otherTenantId);
});

describe("parseDelimited", () => {
  it("parses CSV with quoted commas, embedded newlines, and escaped quotes", () => {
    const rows = parseDelimited(
      'a,b\n"1,2","x""y"\n"multi\nline",z',
      "csv",
    );
    expect(rows).toEqual([
      { a: "1,2", b: 'x"y' },
      { a: "multi\nline", b: "z" },
    ]);
  });

  it("parses JSONL, skipping blank lines and stringifying non-string values", () => {
    const rows = parseDelimited(
      '{"text":"a","frequency":3}\n\n{"text":"b"}',
      "jsonl",
    );
    expect(rows).toEqual([
      { text: "a", frequency: "3" },
      { text: "b" },
    ]);
  });

  it("throws on malformed JSONL", () => {
    expect(() => parseDelimited("not json\n", "jsonl")).toThrow();
  });

  it("strips a leading UTF-8 BOM from CSV headers", () => {
    const rows = parseDelimited("\uFEFFtext,category\nq1,c1", "csv");
    expect(rows).toEqual([{ text: "q1", category: "c1" }]);
  });

  it("strips a leading UTF-8 BOM from JSONL", () => {
    const rows = parseDelimited("\uFEFF{\"text\":\"q1\"}\n{\"text\":\"q2\"}", "jsonl");
    expect(rows).toEqual([{ text: "q1" }, { text: "q2" }]);
  });
});

describe("normalizeQueryRow", () => {
  it("returns null when no usable text", () => {
    expect(normalizeQueryRow({ text: "  " })).toBeNull();
    expect(normalizeQueryRow({ category: "x" })).toBeNull();
    expect(normalizeQueryRow({ query: "  " })).toBeNull();
  });

  it("maps text/query/query_text and queryType/query_type aliases", () => {
    expect(normalizeQueryRow({ query: "  跑步 鞋 " })).toEqual({ text: "跑步 鞋" });
    expect(normalizeQueryRow({ query_text: "咖啡机", query_type: "explore" })).toEqual({
      text: "咖啡机",
      queryType: "explore",
    });
  });

  it("keeps category and parses frequency, dropping invalid ones", () => {
    expect(
      normalizeQueryRow({ text: "t", category: "c", frequency: "12" }),
    ).toEqual({ text: "t", category: "c", frequency: 12 });
    expect(normalizeQueryRow({ text: "t", frequency: "lots" })).toEqual({ text: "t" });
  });
});

describe("query import API", () => {
  it("returns 401 without a session", async () => {
    const res = await importQueries("", { format: "csv", content: CSV_CONTENT });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 403 when a rater tries to import", async () => {
    const res = await importQueries(raterCookie, { format: "csv", content: CSV_CONTENT });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    // Nothing was imported by the rejected attempt.
    const list = await fetchQueries("?limit=50", { cookie: adminCookie });
    expect(((await list.json()) as { total: number }).total).toBe(0);
  });

  it("imports a CSV file with in-file duplicates and missing-text rows", async () => {
    const res = await importQueries(adminCookie, { format: "csv", content: CSV_CONTENT });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ imported: 3, duplicates: 1, skipped: 1 });
  });

  it("counts library duplicates when re-importing the same file", async () => {
    const res = await importQueries(adminCookie, { format: "csv", content: CSV_CONTENT });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ imported: 0, duplicates: 4, skipped: 1 });
  });

  it("imports JSONL with duplicates and skipped rows", async () => {
    const res = await importQueries(adminCookie, { format: "jsonl", content: JSONL_CONTENT });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ imported: 2, duplicates: 1, skipped: 1 });
  });

  it("imports more rows than fit in one SQL statement (D1's 100-variable cap)", async () => {
    // 25 rows x 8 columns = 200 bound variables: without chunking the bulk
    // insert exceeds D1's per-statement variable limit and 500s. Runs in
    // its own project so the shared list assertions below stay unaffected.
    const created = await SELF.fetch(`${BASE}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ name: "bulk-query-import-target" }),
    });
    const id = ((await created.json()) as { id: string }).id;
    const lines = ["text"];
    for (let i = 0; i < 25; i++) lines.push(`批量查询${i}`);
    const res = await SELF.fetch(`${BASE}/api/projects/${id}/queries/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ format: "csv", content: lines.join("\n") }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ imported: 25, duplicates: 0, skipped: 0 });
  });

  it("dedupes by normalized text hash, not raw text", async () => {
    const res = await importQueries(adminCookie, {
      format: "jsonl",
      content: '{"text":"  耐克   跑鞋 "}\n',
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ imported: 0, duplicates: 1, skipped: 0 });
  });

  it("returns 413 when content exceeds 5MB by byte length", async () => {
    // "汉" is 3 UTF-8 bytes: char count < 5M but byte count > 5MB.
    const big = "汉".repeat(Math.ceil((FIVE_MB + 1) / 3));
    expect(big.length).toBeLessThan(FIVE_MB);
    const res = await importQueries(adminCookie, { format: "csv", content: big });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "file_too_large" });
  });

  it("returns 400 for malformed file content", async () => {
    const res = await importQueries(adminCookie, { format: "jsonl", content: "not json\n" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_content" });
  });

  it("returns 400 for an unsupported format", async () => {
    const res = await importQueries(adminCookie, { format: "tsv", content: "a\tb\n" });
    expect(res.status).toBe(400);
  });

  it("returns 404 for a project owned by another tenant", async () => {
    const res = await importQueries(otherTenantCookie, {
      format: "csv",
      content: CSV_CONTENT,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("query list API", () => {
  it("lists queries with limit/offset pagination and a stable shape", async () => {
    const list = await fetchQueries("?limit=50&offset=0", { cookie: adminCookie });
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      total: number;
      queries: Array<Record<string, unknown>>;
    };
    // 3 CSV rows + 2 JSONL rows imported above.
    expect(body.total).toBe(5);
    expect(body.queries).toHaveLength(5);
    const iphone = body.queries.find((q) => q.text === "iphone 15 手机壳")!;
    expect(Object.keys(iphone).sort()).toEqual([
      "category",
      "createdAt",
      "frequency",
      "id",
      "queryType",
      "text",
    ]);
    expect(iphone).toMatchObject({
      category: "electronics",
      queryType: "product",
      frequency: 100,
    });
  });

  it("honors offset and clamps the page size", async () => {
    const page = await fetchQueries("?limit=2&offset=4", { cookie: adminCookie });
    const body = (await page.json()) as { total: number; queries: unknown[] };
    expect(body.total).toBe(5);
    expect(body.queries).toHaveLength(1);

    const huge = await fetchQueries("?limit=9999", { cookie: adminCookie });
    const hugeBody = (await huge.json()) as { queries: unknown[] };
    expect(hugeBody.queries).toHaveLength(5);
  });

  it("filters by query text case-insensitively", async () => {
    const list = await fetchQueries("?q=IPHONE", { cookie: adminCookie });
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      total: number;
      queries: Array<{ text: string }>;
    };
    expect(body.total).toBe(1);
    expect(body.queries[0]?.text).toBe("iphone 15 手机壳");

    const none = await fetchQueries("?q=no-such-query", { cookie: adminCookie });
    const noneBody = (await none.json()) as { total: number; queries: unknown[] };
    expect(noneBody.total).toBe(0);
    expect(noneBody.queries).toEqual([]);
  });

  it("lets any tenant member read the list, but not other tenants", async () => {
    const rater = await fetchQueries("", { cookie: raterCookie });
    expect(rater.status).toBe(200);

    const other = await fetchQueries("", { cookie: otherTenantCookie });
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: "not_found" });
  });
});
