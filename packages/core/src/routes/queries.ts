import { zValidator } from "../validation";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { Database } from "../db/database";
import { projects, queries } from "../db/schema";
import { queryHash } from "../judging/fingerprint";
import { normalizeQueryRow, parseDelimited } from "../judging/parse";
import { requireAuth, requireRole } from "../middleware/auth";
import { tenantScope, type TenantAppEnv } from "../middleware/tenant";
import { dbFor } from "../runtime/context";

type Query = typeof queries.$inferSelect;

const MAX_CONTENT_BYTES = 5 * 1024 * 1024;

const importSchema = z
  .object({
    format: z.enum(["csv", "jsonl"]),
    content: z.string(),
  })
  .strict();

const MAX_PAGE_LIMIT = 500;

const listSchema = z.object({
  limit: z.coerce.number().int().min(1).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().trim().max(200).optional(),
});

function serialize(row: Query) {
  return {
    id: row.id,
    text: row.text,
    category: row.category,
    queryType: row.queryType,
    frequency: row.frequency,
    createdAt: row.createdAt,
  };
}

const app = new Hono<TenantAppEnv>();

app.use("*", requireAuth, tenantScope);

/** Confirms the project belongs to the caller's tenant; cross-tenant ids
 * are indistinguishable from missing rows (404), matching projects.ts. */
async function findOwningProject(
  db: Database,
  id: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0;
}

app.post(
  "/import",
  requireRole("tenant_admin", "project_manager"),
  zValidator("json", importSchema),
  async (c) => {
    const db = dbFor(c);
    const projectId = c.req.param("id") ?? "";
    const tenantId = c.get("tenantId");

    if (!(await findOwningProject(db, projectId, tenantId))) {
      return c.json({ error: "not_found" }, 404);
    }

    const { format, content } = c.req.valid("json");
    if (new TextEncoder().encode(content).length > MAX_CONTENT_BYTES) {
      return c.json({ error: "file_too_large" }, 413);
    }

    let rawRows;
    try {
      rawRows = parseDelimited(content, format);
    } catch {
      return c.json({ error: "invalid_content" }, 400);
    }

    const existing = await db
      .select({ hash: queries.hash })
      .from(queries)
      .where(eq(queries.projectId, projectId));
    const libraryHashes = new Set(existing.map((row) => row.hash));

    // Both library duplicates (project_id + hash unique index) and
    // in-file duplicates count towards `duplicates`; rows without usable
    // text count towards `skipped`.
    const seen = new Set<string>();
    const toInsert: Query[] = [];
    let duplicates = 0;
    let skipped = 0;

    for (const raw of rawRows) {
      const row = normalizeQueryRow(raw);
      if (!row) {
        skipped++;
        continue;
      }
      const hash = queryHash(row.text);
      if (libraryHashes.has(hash) || seen.has(hash)) {
        duplicates++;
        seen.add(hash);
        continue;
      }
      seen.add(hash);
      toInsert.push({
        id: crypto.randomUUID(),
        projectId,
        text: row.text,
        category: row.category ?? null,
        queryType: row.queryType ?? null,
        frequency: row.frequency ?? null,
        hash,
        createdAt: new Date(),
      });
    }

    // D1/SQLite caps the bound variables of a single statement at 100, so
    // bulk inserts are chunked (8 columns per row -> 12 rows per statement).
    const INSERT_CHUNK_SIZE = 12;
    for (let i = 0; i < toInsert.length; i += INSERT_CHUNK_SIZE) {
      await db.insert(queries).values(toInsert.slice(i, i + INSERT_CHUNK_SIZE));
    }
    return c.json({ imported: toInsert.length, duplicates, skipped }, 201);
  },
);

app.get("/", zValidator("query", listSchema), async (c) => {
  const db = dbFor(c);
  const projectId = c.req.param("id") ?? "";
  const tenantId = c.get("tenantId");

  if (!(await findOwningProject(db, projectId, tenantId))) {
    return c.json({ error: "not_found" }, 404);
  }

  const { limit, offset, q } = c.req.valid("query");
  const pageSize = Math.min(limit, MAX_PAGE_LIMIT);
  const where = and(
    eq(queries.projectId, projectId),
    q && q !== ""
      ? sql`lower(${queries.text}) like ${`%${q.toLowerCase()}%`}`
      : undefined,
  );
  const totalRow = await db
    .select({ n: count() })
    .from(queries)
    .where(where);
  const rows = await db
    .select()
    .from(queries)
    .where(where)
    .orderBy(asc(queries.createdAt), asc(queries.id))
    .limit(pageSize)
    .offset(offset);

  return c.json({ queries: rows.map(serialize), total: totalRow[0].n });
});

export default app;
