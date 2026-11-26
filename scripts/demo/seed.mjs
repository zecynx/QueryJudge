#!/usr/bin/env node
/**
 * scripts/demo/seed.mjs — 本地开发环境演示数据注入（M1–M3 全功能体验）
 *
 * 向本地 D1（packages/worker/.wrangler/state）注入一套中文电商演示数据，
 * 挂在当前已存在的 admin 用户与项目下（脚本运行时从 D1 动态读取其 ID，
 * 不会修改/删除任何已有数据）：
 *
 *   - 2 个演示成员：demo-rater@demo.local（标注员）、demo-arbitrator@demo.local（仲裁员）
 *     密码哈希为占位符（demo-no-login），不能直接登录；如需以他们的身份体验，
 *     请在「成员」页使用「重置密码」为他们设置新密码。
 *   - 8 条中文电商 query（蓝牙耳机/跑步鞋/保温杯/机械键盘/儿童水杯/瑜伽垫/空气炸锅/钢笔礼盒）。
 *   - 轮次 R1「v1.1 基线」(status=done)：8 query × 3 商品 = 24 pairs 全部 finalized。
 *     22 对双评一致（judgments source='human'，grade 16×3 / 4×2 / 1×1 / 1×0，低分带理由），
 *     2 对仲裁定稿（judgments source='arbitration' + arbitrations 行，
 *     overruled_assignment_ids 指向两条真实 assignments）。
 *     24 条 gold_labels active v1，fingerprint 按项目指纹字段基于 R1 快照计算。
 *   - 轮次 R2「v1.2 排序实验」(status=draft，未启动)：同样 24 pairs ——
 *     17 个商品不变（finalized, reuse_flag=1, judgment source='reused', reason='复用自第 1 版标签'）、
 *     4 个商品标题/价格明显变化（invalidated, prev_grade/prev_fingerprint 指向 R1 标签与指纹）、
 *     3 个全新商品（pending）。
 *
 * 用法：
 *   node scripts/demo/seed.mjs               # 生成 seed.sql 并注入本地 D1（幂等：先清后插）
 *   node scripts/demo/seed.mjs --sql-only    # 只生成 scripts/demo/seed.sql，不执行
 *   node scripts/demo/seed.mjs --reset-only  # 只清除演示数据（按演示 ID 前缀删除，不动其他数据）
 *
 * 完全重置环境：rm -rf packages/worker/.wrangler/state，重启 dev server 重新完成初始化，
 * 再运行本脚本即可（admin/项目 ID 会重新动态读取）。
 *
 * 哈希实现（queryHash / productFingerprint）与
 * packages/worker/src/judging/fingerprint.ts 完全一致（sha256 hex；
 * fingerprint = 按字段顺序拼接 `field=value` 行、以 \n 连接后取 sha256），
 * 已与 TS 实现交叉验证（含 null→""、key 顺序无关、空白归一化）。
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SQL_PATH = join(ROOT, "scripts", "demo", "seed.sql");
const SQL_ONLY = process.argv.includes("--sql-only");
const RESET_ONLY = process.argv.includes("--reset-only");

// ---------------------------------------------------------------------------
// Hashing — mirrors packages/worker/src/judging/fingerprint.ts EXACTLY.
// ---------------------------------------------------------------------------
const sha256Hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const queryHash = (text) =>
  sha256Hex(text.trim().replace(/\s+/g, " ").toLowerCase());
const productFingerprint = (fields, product) =>
  sha256Hex(
    fields
      .map((f) => `${f}=${product[f] == null ? "" : String(product[f])}`)
      .join("\n"),
  );

// Self-checks against known vectors / normalization semantics.
if (
  sha256Hex("abc") !==
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
) {
  throw new Error("sha256 self-check failed");
}
if (queryHash("  蓝牙\t耳机 ") !== queryHash("蓝牙 耳机")) {
  throw new Error("queryHash normalization self-check failed");
}

// ---------------------------------------------------------------------------
// Demo dataset definition.
// ---------------------------------------------------------------------------
const ID_PREFIX = "de10de10-de10-4de1-8de1-";
const demoId = (n) => ID_PREFIX + n.toString(16).padStart(12, "0");

const H = 3600;
const D = 24 * H;
const now = Math.floor(Date.now() / 1000);

const QUERIES = [
  { text: "蓝牙耳机", category: "数码电子", frequency: 9500 },
  { text: "跑步鞋", category: "运动户外", frequency: 8800 },
  { text: "保温杯", category: "家居生活", frequency: 7600 },
  { text: "机械键盘", category: "数码电子", frequency: 6200 },
  { text: "儿童水杯", category: "母婴用品", frequency: 5400 },
  { text: "瑜伽垫", category: "运动户外", frequency: 4800 },
  { text: "空气炸锅", category: "家用电器", frequency: 7200 },
  { text: "钢笔礼盒", category: "文具文创", frequency: 2100 },
];

// 24 R1 products, query-major order (query 0..7, three each).
// grade   → R1 agreed final grade (double human judgments, same grade)
// arb     → R1 arbitration case: two disagreeing human grades + final verdict
// reasons → per-judge reasons aligned with [seq1, seq2] grades (null = no reason)
// r2      → "same" | { title?, price? } (changed snapshot) | { replace: {...} } (new product)
const PRODUCTS = [
  // Q1 蓝牙耳机
  { q: 0, pid: "BTE-1001", title: "索尼 WF-1000XM5 真无线蓝牙耳机 主动降噪 黑色", price: "1699.00", attrs: { 品牌: "索尼", 型号: "WF-1000XM5", 佩戴方式: "入耳式" }, grade: 3, r2: "same" },
  { q: 0, pid: "BTE-1002", title: "Apple AirPods Pro 2 主动降噪 真无线蓝牙耳机", price: "1899.00", attrs: { 品牌: "Apple", 型号: "AirPods Pro 2" }, grade: 3, r2: "same" },
  { q: 0, pid: "BTE-1003", title: "小米 Redmi Buds 5 真无线蓝牙耳机 40小时长续航", price: "249.00", attrs: { 品牌: "小米", 型号: "Redmi Buds 5" }, grade: 2, r2: "same" },
  // Q2 跑步鞋
  { q: 1, pid: "RUN-2001", title: "耐克 Air Zoom Pegasus 40 男子缓震跑步鞋", price: "899.00", attrs: { 品牌: "耐克", 型号: "Pegasus 40" }, grade: 3, r2: "same" },
  { q: 1, pid: "RUN-2002", title: "亚瑟士 GEL-KAYANO 30 稳定支撑跑步鞋 男款", price: "1390.00", attrs: { 品牌: "亚瑟士", 型号: "GEL-KAYANO 30" }, grade: 3, r2: "same" },
  { q: 1, pid: "RUN-2003", title: "回力 复古帆布鞋 男女同款 休闲板鞋", price: "99.00", attrs: { 品牌: "回力" }, grade: 0, reasons: ["商品为帆布休闲鞋，与「跑步鞋」的功能场景不符", "帆布鞋无法用于跑步运动，完全不相关"], r2: { title: "回力 轻便缓震跑步鞋 透气运动鞋 男女同款", price: "159.00" } },
  // Q3 保温杯
  { q: 2, pid: "CUP-3001", title: "膳魔师 JNL-502 不锈钢保温杯 500ml 一键弹盖", price: "228.00", attrs: { 品牌: "膳魔师", 型号: "JNL-502" }, grade: 3, r2: "same" },
  { q: 2, pid: "CUP-3002", title: "象印 SM-SA48 真空不锈钢保温杯 480ml", price: "329.00", attrs: { 品牌: "象印", 型号: "SM-SA48" }, grade: 3, r2: "same" },
  { q: 2, pid: "CUP-3003", title: "乐扣乐扣 304不锈钢保温杯 学生便携水杯 450ml", price: "59.00", attrs: { 品牌: "乐扣乐扣" }, grade: 2, r2: { title: "乐扣乐扣 2025新款 304不锈钢保温杯 学生便携水杯 450ml", price: "89.00" } },
  // Q4 机械键盘
  { q: 3, pid: "KBD-4001", title: "罗技 G PRO X 机械键盘 青轴 RGB 游戏键盘", price: "1299.00", attrs: { 品牌: "罗技", 型号: "G PRO X" }, grade: 3, r2: "same" },
  { q: 3, pid: "KBD-4002", title: "ikbc C87 樱桃轴机械键盘 87键 办公打字", price: "399.00", attrs: { 品牌: "ikbc", 型号: "C87" }, arb: { grades: [3, 2], final: 3, reason: "两位标注员对办公定位是否影响相关度判断不一；商品本身为典型机械键盘，与 query 高度相关，定为 3 分。", reasons: [null, "办公定位、无背光，与游戏向机械键盘的预期略有差距"] }, r2: "same" },
  { q: 3, pid: "KBD-4003", title: "雷柏 V500PRO 机械键盘 混光 黑轴 104键", price: "199.00", attrs: { 品牌: "雷柏", 型号: "V500PRO" }, grade: 3, r2: { replace: { pid: "KBD-4013", title: "樱桃 MX3.0S 机械键盘 铝合金机身 RGB 游戏键盘", price: "1099.00", attrs: { 品牌: "樱桃", 型号: "MX3.0S" } } } },
  // Q5 儿童水杯
  { q: 4, pid: "BABY-5001", title: "膳魔师 儿童保温杯 316不锈钢 防漏吸管杯 320ml", price: "199.00", attrs: { 品牌: "膳魔师" }, grade: 3, r2: "same" },
  { q: 4, pid: "BABY-5002", title: "乐扣乐扣 儿童水杯 Tritan材质 防摔带刻度 350ml", price: "79.00", attrs: { 品牌: "乐扣乐扣" }, grade: 3, r2: "same" },
  { q: 4, pid: "BABY-5003", title: "富光 儿童保温水杯 智能显温 幼儿园专用", price: "49.00", attrs: { 品牌: "富光" }, grade: 2, r2: { title: "富光 儿童保温水杯 数显温度 防摔幼儿园水杯 316不锈钢", price: "69.00" } },
  // Q6 瑜伽垫
  { q: 5, pid: "YOGA-6001", title: "Keep 瑜伽垫 加厚防滑 TPE 初学者 80cm", price: "139.00", attrs: { 品牌: "Keep" }, grade: 3, r2: "same" },
  { q: 5, pid: "YOGA-6002", title: "lululemon The Reversible Mat 双面瑜伽垫 5mm", price: "580.00", attrs: { 品牌: "lululemon" }, grade: 2, r2: "same" },
  { q: 5, pid: "YOGA-6003", title: "李宁 瑜伽垫 防滑耐磨 加厚10mm 健身垫", price: "79.00", attrs: { 品牌: "李宁" }, grade: 3, r2: { price: "119.00" } },
  // Q7 空气炸锅
  { q: 6, pid: "AIR-7001", title: "美的 空气炸锅 5.5L 无油低脂 家用多功能", price: "399.00", attrs: { 品牌: "美的" }, grade: 3, r2: "same" },
  { q: 6, pid: "AIR-7002", title: "九阳 空气炸锅 4.5L 可视窗口 免翻面", price: "329.00", attrs: { 品牌: "九阳" }, arb: { grades: [2, 3], final: 2, reason: "商品确为空气炸锅且功能匹配，但 4.5L 容量偏小、为老款，与主流需求有差距，定为 2 分。", reasons: ["容量偏小且为老款，匹配度一般", null] }, r2: "same" },
  { q: 6, pid: "AIR-7003", title: "山本 空气炸锅 3L 迷你家用 智能触控", price: "259.00", attrs: { 品牌: "山本" }, grade: 3, r2: { replace: { pid: "AIR-7013", title: "苏泊尔 空气炸锅 6L 大容量 蒸汽嫩炸 可视", price: "499.00", attrs: { 品牌: "苏泊尔" } } } },
  // Q8 钢笔礼盒
  { q: 7, pid: "PEN-8001", title: "派克 IM系列 钢笔礼盒装 商务送礼 免费刻字", price: "458.00", attrs: { 品牌: "派克", 系列: "IM" }, grade: 3, r2: "same" },
  { q: 7, pid: "PEN-8002", title: "凌美 Safari 狩猎者钢笔 礼盒装 EF尖", price: "268.00", attrs: { 品牌: "凌美", 系列: "Safari" }, grade: 3, r2: "same" },
  { q: 7, pid: "PEN-8003", title: "英雄 616 钢笔 复古学生练字 老式吸墨", price: "25.00", attrs: { 品牌: "英雄", 型号: "616" }, grade: 1, reasons: ["query 强调礼盒送礼场景，商品为学生自用简装，场景不匹配", "仅品类相关、无礼盒属性，送礼场景不适用"], r2: { replace: { pid: "PEN-8013", title: "英雄 100 金笔 钢笔礼盒 商务收藏 14K金尖", price: "899.00", attrs: { 品牌: "英雄", 型号: "100" } } } },
];

// R2 lineup per query, in rank order (rank = position + 1). "NEW:<pid>" is
// the replacement product of that query's r2.replace slot.
const R2_LINEUP = [
  [1, 0, 2],
  [3, 5, 4],
  [8, 6, 7],
  ["NEW:KBD-4013", 9, 10],
  [13, 14, 12],
  [15, 16, 17],
  [18, "NEW:AIR-7013", 19],
  ["NEW:PEN-8013", 21, 22],
];

// ---------------------------------------------------------------------------
// Pre-flight consistency checks on the dataset definition.
// ---------------------------------------------------------------------------
function checkDataset() {
  const errors = [];
  if (PRODUCTS.length !== 24) errors.push(`expected 24 R1 products, got ${PRODUCTS.length}`);
  const arbIdx = PRODUCTS.map((p, i) => (p.arb ? i : -1)).filter((i) => i >= 0);
  if (arbIdx.length !== 2) errors.push(`expected 2 arbitration pairs, got ${arbIdx.length}`);
  const agreed = PRODUCTS.filter((p) => !p.arb);
  if (agreed.length !== 22) errors.push(`expected 22 agreed pairs, got ${agreed.length}`);
  const dist = { 0: 0, 1: 0, 2: 0, 3: 0 };
  for (const p of agreed) dist[p.grade]++;
  if (dist[3] !== 16 || dist[2] !== 4 || dist[1] !== 1 || dist[0] !== 1) {
    errors.push(`agreed grade distribution off: ${JSON.stringify(dist)}`);
  }
  for (const p of agreed) {
    if ((p.grade < 2) !== Array.isArray(p.reasons)) {
      errors.push(`${p.pid}: grade<2 pairs must carry per-judge reasons`);
    }
  }
  let same = 0, changed = 0, replaced = 0;
  for (const p of PRODUCTS) {
    if (p.r2 === "same") same++;
    else if (p.r2.replace) replaced++;
    else changed++;
  }
  if (same !== 17 || changed !== 4 || replaced !== 3) {
    errors.push(`R2 disposition off: same=${same} changed=${changed} replaced=${replaced}`);
  }
  const hashes = new Set(QUERIES.map((q) => queryHash(q.text)));
  if (hashes.size !== QUERIES.length) errors.push("query hash collision in demo set");
  if (errors.length > 0) throw new Error(`dataset check failed:\n  ${errors.join("\n  ")}`);
}
checkDataset();

// ---------------------------------------------------------------------------
// Read the existing admin user / project from local D1 (never modified).
// ---------------------------------------------------------------------------
function wrangler(args) {
  return execFileSync(
    "pnpm",
    ["--filter", "worker", "exec", "wrangler", "d1", "execute", "DB", "--local", ...args],
    { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}
function d1Query(label, sql) {
  const tmp = mkdtempSync(join(tmpdir(), "demo-seed-"));
  try {
    const file = join(tmp, `${label}.sql`);
    writeFileSync(file, sql);
    const out = wrangler(["--json", "--file", file]);
    const parsed = JSON.parse(out.slice(out.indexOf("[")));
    return parsed.map((r) => r.results);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const [[adminRow], [projectRow]] = d1Query(
  "meta",
  `SELECT u.id AS user_id, u.tenant_id AS tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.role = 'tenant_admin' ORDER BY u.created_at LIMIT 1;
   SELECT id AS project_id, tenant_id AS tenant_id, fingerprint_fields AS fingerprint_fields FROM projects ORDER BY created_at LIMIT 1;`,
);
if (!adminRow || !projectRow) {
  throw new Error("未找到 admin 用户或项目 —— 请先完成本地初始化设置（setup）。");
}
if (adminRow.tenant_id !== projectRow.tenant_id) {
  throw new Error("admin 用户与项目不属于同一 tenant，已中止。");
}
const ADMIN_ID = adminRow.user_id;
const TENANT_ID = adminRow.tenant_id;
const PROJECT_ID = projectRow.project_id;
const FINGERPRINT_FIELDS = JSON.parse(projectRow.fingerprint_fields);
console.log(`admin user: ${ADMIN_ID}\nproject:    ${PROJECT_ID}\nfingerprint fields: ${FINGERPRINT_FIELDS.join(", ")}`);

// ---------------------------------------------------------------------------
// Build all rows.
// ---------------------------------------------------------------------------
const RATER_ID = demoId(0x1);
const ARBITRATOR_ID = demoId(0x2);
const R1_ID = demoId(0x20);
const R2_ID = demoId(0x21);

const R1_CREATED = now - 3 * D;
const R2_CREATED = now - 1 * D;

const sqlStr = (v) =>
  v === null || v === undefined ? "NULL" : `'${String(v).replace(/'/g, "''")}'`;
const sqlNum = (v) => (v === null || v === undefined ? "NULL" : String(v));
const statements = [];
const insert = (table, cols, vals) =>
  statements.push(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${vals.join(", ")});`);

// users + memberships (created 3.5 days ago)
insert("users", ["id", "tenant_id", "email", "name", "password_hash", "status", "created_at"],
  [sqlStr(RATER_ID), sqlStr(TENANT_ID), sqlStr("demo-rater@demo.local"), sqlStr("演示标注员"), sqlStr("demo-no-login"), sqlStr("active"), sqlNum(now - 3 * D - 12 * H)]);
insert("users", ["id", "tenant_id", "email", "name", "password_hash", "status", "created_at"],
  [sqlStr(ARBITRATOR_ID), sqlStr(TENANT_ID), sqlStr("demo-arbitrator@demo.local"), sqlStr("演示仲裁员"), sqlStr("demo-no-login"), sqlStr("active"), sqlNum(now - 3 * D - 12 * H)]);
insert("memberships", ["id", "user_id", "tenant_id", "role", "project_id", "created_at"],
  [sqlStr(demoId(0x3)), sqlStr(RATER_ID), sqlStr(TENANT_ID), sqlStr("rater"), sqlStr(PROJECT_ID), sqlNum(now - 3 * D - 12 * H)]);
insert("memberships", ["id", "user_id", "tenant_id", "role", "project_id", "created_at"],
  [sqlStr(demoId(0x4)), sqlStr(ARBITRATOR_ID), sqlStr(TENANT_ID), sqlStr("arbitrator"), sqlStr(PROJECT_ID), sqlNum(now - 3 * D - 12 * H)]);

// queries
const queryIds = QUERIES.map((_, i) => demoId(0x10 + i));
QUERIES.forEach((q, i) => {
  insert("queries", ["id", "project_id", "text", "category", "query_type", "frequency", "hash", "created_at"],
    [sqlStr(queryIds[i]), sqlStr(PROJECT_ID), sqlStr(q.text), sqlStr(q.category), "NULL", sqlNum(q.frequency), sqlStr(queryHash(q.text)), sqlNum(R1_CREATED)]);
});

// rounds
insert("eval_rounds", ["id", "project_id", "name", "status", "config", "created_at"],
  [sqlStr(R1_ID), sqlStr(PROJECT_ID), sqlStr("v1.1 基线"), sqlStr("done"), sqlStr("{}"), sqlNum(R1_CREATED + H)]);
insert("eval_rounds", ["id", "project_id", "name", "status", "config", "created_at"],
  [sqlStr(R2_ID), sqlStr(PROJECT_ID), sqlStr("v1.2 排序实验"), sqlStr("draft"), sqlStr("{}"), sqlNum(R2_CREATED)]);

// --- R1 snapshots / pairs / assignments / judgments / arbitrations / labels ---
const snapId = (round, i) => demoId((round === 1 ? 0x100 : 0x200) + i);
const pairId = (round, i) => demoId((round === 1 ? 0x300 : 0x400) + i);
const assignId = (i) => demoId(0x1000 + i);
const judgeId = (i) => demoId(0x2000 + i);
const arbId = (i) => demoId(0x3000 + i);
const labelId = (i) => demoId(0x4000 + i);

const fpRecord = (p) => ({
  title: p.title,
  category: QUERIES[p.q].category,
  image_url: `https://picsum.photos/seed/${p.pid}/400/400`,
  price: p.price,
});

let assignSeq = 0;
let judgeSeq = 0;
PRODUCTS.forEach((p, i) => {
  const fp = productFingerprint(FINGERPRINT_FIELDS, fpRecord(p));
  const capturedAt = R1_CREATED + 2 * H;
  insert("product_snapshots",
    ["id", "project_id", "product_id", "title", "category", "image_url", "price", "attrs", "fingerprint", "captured_at", "round_id"],
    [sqlStr(snapId(1, i)), sqlStr(PROJECT_ID), sqlStr(p.pid), sqlStr(p.title), sqlStr(QUERIES[p.q].category), sqlStr(fpRecord(p).image_url), sqlStr(p.price), sqlStr(p.attrs ? JSON.stringify(p.attrs) : null), sqlStr(fp), sqlNum(capturedAt), sqlStr(R1_ID)]);

  // rank within the query = position among that query's products (1..3)
  const rank = PRODUCTS.filter((x) => x.q === p.q).findIndex((x) => x.pid === p.pid) + 1;
  insert("pairs", ["id", "round_id", "query_id", "product_id", "snapshot_id", "rank", "status", "reuse_flag", "prev_grade", "prev_fingerprint", "skip_reuse_detection"],
    [sqlStr(pairId(1, i)), sqlStr(R1_ID), sqlStr(queryIds[p.q]), sqlStr(p.pid), sqlStr(snapId(1, i)), sqlNum(rank), sqlStr("finalized"), sqlNum(0), "NULL", "NULL", sqlNum(0)]);

  // Two assignments per pair; judge order alternates by slot parity.
  const seq1Judge = i % 2 === 0 ? RATER_ID : ARBITRATOR_ID;
  const seq2Judge = i % 2 === 0 ? ARBITRATOR_ID : RATER_ID;
  const assignedAt = R1_CREATED + 3 * H + i * Math.floor(1.5 * H);
  const submitted1 = assignedAt + (10 + (i % 7) * 5) * 60;
  const submitted2 = submitted1 + (8 + (i % 5) * 6) * 60;
  const a1 = assignId(assignSeq++);
  const a2 = assignId(assignSeq++);
  insert("assignments", ["id", "pair_id", "user_id", "kind", "seq", "status", "assigned_at", "submitted_at"],
    [sqlStr(a1), sqlStr(pairId(1, i)), sqlStr(seq1Judge), sqlStr("initial"), sqlNum(1), sqlStr("submitted"), sqlNum(assignedAt), sqlNum(submitted1)]);
  insert("assignments", ["id", "pair_id", "user_id", "kind", "seq", "status", "assigned_at", "submitted_at"],
    [sqlStr(a2), sqlStr(pairId(1, i)), sqlStr(seq2Judge), sqlStr("initial"), sqlNum(2), sqlStr("submitted"), sqlNum(assignedAt + 30 * 60), sqlNum(submitted2)]);

  const grades = p.arb ? p.arb.grades : [p.grade, p.grade];
  const reasons = p.arb ? p.arb.reasons : p.reasons ?? [null, null];
  insert("judgments", ["id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at"],
    [sqlStr(judgeId(judgeSeq++)), sqlStr(pairId(1, i)), sqlStr(a1), sqlStr("human"), sqlNum(grades[0]), sqlStr(reasons[0]), sqlStr(seq1Judge), sqlNum(submitted1)]);
  insert("judgments", ["id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at"],
    [sqlStr(judgeId(judgeSeq++)), sqlStr(pairId(1, i)), sqlStr(a2), sqlStr("human"), sqlNum(grades[1]), sqlStr(reasons[1]), sqlStr(seq2Judge), sqlNum(submitted2)]);

  // Final grade + label source; arbitration rows for disagreement pairs.
  let finalGrade = p.grade;
  let labelSource = "human";
  let finalizedAt = submitted2;
  if (p.arb) {
    finalGrade = p.arb.final;
    labelSource = "arbitration";
    finalizedAt = submitted2 + H;
    insert("arbitrations", ["id", "pair_id", "arbitrator_id", "grade", "reason", "overruled_assignment_ids", "created_at"],
      [sqlStr(arbId(i)), sqlStr(pairId(1, i)), sqlStr(ADMIN_ID), sqlNum(finalGrade), sqlStr(p.arb.reason), sqlStr(JSON.stringify([a1, a2])), sqlNum(finalizedAt)]);
    insert("judgments", ["id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at"],
      [sqlStr(judgeId(judgeSeq++)), sqlStr(pairId(1, i)), "NULL", sqlStr("arbitration"), sqlNum(finalGrade), sqlStr(p.arb.reason), sqlStr(ADMIN_ID), sqlNum(finalizedAt)]);
  }

  insert("gold_labels", ["id", "project_id", "query_id", "product_id", "grade", "fingerprint", "version", "source", "active", "superseded_by", "created_at", "updated_at"],
    [sqlStr(labelId(i)), sqlStr(PROJECT_ID), sqlStr(queryIds[p.q]), sqlStr(p.pid), sqlNum(finalGrade), sqlStr(fp), sqlNum(1), sqlStr(labelSource), sqlNum(1), "NULL", sqlNum(finalizedAt), sqlNum(finalizedAt)]);
});

// --- R2 snapshots / pairs / reused judgments ---
let r2SnapSeq = 0;
let r2PairSeq = 0;
for (let q = 0; q < QUERIES.length; q++) {
  R2_LINEUP[q].forEach((entry, rankIdx) => {
    const isNew = typeof entry === "string" && entry.startsWith("NEW:");
    const src = isNew
      ? PRODUCTS.find((p) => p.q === q && p.r2.replace?.pid === entry.slice(4))
      : PRODUCTS[entry];
    if (!src) throw new Error(`R2 lineup entry ${entry} has no matching R1 product`);
    const r1p = src;
    const changed = !isNew && r1p.r2 !== "same";
    const content = isNew
      ? { pid: r1p.r2.replace.pid, title: r1p.r2.replace.title, price: r1p.r2.replace.price, attrs: r1p.r2.replace.attrs }
      : {
          pid: r1p.pid,
          title: changed && r1p.r2.title ? r1p.r2.title : r1p.title,
          price: changed && r1p.r2.price ? r1p.r2.price : r1p.price,
          attrs: r1p.attrs,
        };
    const record = {
      title: content.title,
      category: QUERIES[q].category,
      image_url: `https://picsum.photos/seed/${content.pid}/400/400`,
      price: content.price,
    };
    const fp = productFingerprint(FINGERPRINT_FIELDS, record);
    const si = r2SnapSeq++;
    const pi = r2PairSeq++;
    insert("product_snapshots",
      ["id", "project_id", "product_id", "title", "category", "image_url", "price", "attrs", "fingerprint", "captured_at", "round_id"],
      [sqlStr(snapId(2, si)), sqlStr(PROJECT_ID), sqlStr(content.pid), sqlStr(content.title), sqlStr(QUERIES[q].category), sqlStr(record.image_url), sqlStr(content.price), sqlStr(content.attrs ? JSON.stringify(content.attrs) : null), sqlStr(fp), sqlNum(R2_CREATED + 30 * 60), sqlStr(R2_ID)]);

    const r1LabelGrade = r1p.arb ? r1p.arb.final : r1p.grade;
    const r1Fp = productFingerprint(FINGERPRINT_FIELDS, fpRecord(r1p));
    const status = isNew ? "pending" : changed ? "invalidated" : "finalized";
    insert("pairs", ["id", "round_id", "query_id", "product_id", "snapshot_id", "rank", "status", "reuse_flag", "prev_grade", "prev_fingerprint", "skip_reuse_detection"],
      [sqlStr(pairId(2, pi)), sqlStr(R2_ID), sqlStr(queryIds[q]), sqlStr(content.pid), sqlStr(snapId(2, si)), sqlNum(rankIdx + 1), sqlStr(status), sqlNum(status === "finalized" ? 1 : 0), changed ? sqlNum(r1LabelGrade) : "NULL", changed ? sqlStr(r1Fp) : "NULL", sqlNum(0)]);

    if (status === "finalized") {
      // Label reuse reference: no new gold label version, just a reused judgment.
      insert("judgments", ["id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at"],
        [sqlStr(judgeId(judgeSeq++)), sqlStr(pairId(2, pi)), "NULL", sqlStr("reused"), sqlNum(r1LabelGrade), sqlStr("复用自第 1 版标签"), "NULL", sqlNum(R2_CREATED + 40 * 60)]);
    }

    // Fingerprint invariants (verified again after insert below).
    if (!isNew && !changed && fp !== r1Fp) {
      throw new Error(`${content.pid}: unchanged product fingerprint drifted`);
    }
    if (changed && fp === r1Fp) {
      throw new Error(`${content.pid}: changed product fingerprint did not change`);
    }
  });
}

// ---------------------------------------------------------------------------
// Emit SQL (reset section first, so the script is idempotent).
// ---------------------------------------------------------------------------
const RESET_TABLES = [
  "judgments", "arbitrations", "assignments", "gold_labels", "pairs",
  "product_snapshots", "queries", "eval_rounds", "memberships", "users",
];
const header = `-- scripts/demo/seed.sql — generated by scripts/demo/seed.mjs at ${new Date().toISOString()}
-- Demo data for local D1 (M1-M3 walkthrough). Idempotent: the DELETE section
-- removes only rows whose id starts with '${ID_PREFIX}' (all demo rows),
-- never touching real users/projects. Replay: node scripts/demo/seed.mjs
`;
const resetSql = RESET_TABLES.map(
  (t) => `DELETE FROM ${t} WHERE id LIKE '${ID_PREFIX}%';`,
).join("\n");
const sql = `${header}\n-- reset previous demo rows\n${resetSql}\n\n-- demo rows\n${statements.join("\n")}\n`;
writeFileSync(SQL_PATH, sql);
console.log(`wrote ${SQL_PATH} (${statements.length} inserts)`);
if (SQL_ONLY) process.exit(0);

// ---------------------------------------------------------------------------
// Execute against local D1, then verify.
// ---------------------------------------------------------------------------
if (RESET_ONLY) {
  const tmp = mkdtempSync(join(tmpdir(), "demo-seed-"));
  try {
    const file = join(tmp, "reset.sql");
    writeFileSync(file, `${resetSql}\n`);
    wrangler(["--file", file]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log("demo rows removed.");
  process.exit(0);
}

wrangler(["--file", SQL_PATH]);
console.log("seed applied.\n");

const COUNT_TABLES = [
  ["users", `SELECT COUNT(*) AS n FROM users WHERE id LIKE '${ID_PREFIX}%'`],
  ["memberships", `SELECT COUNT(*) AS n FROM memberships WHERE id LIKE '${ID_PREFIX}%'`],
  ["queries", `SELECT COUNT(*) AS n FROM queries WHERE id LIKE '${ID_PREFIX}%'`],
  ["eval_rounds", `SELECT COUNT(*) AS n FROM eval_rounds WHERE id LIKE '${ID_PREFIX}%'`],
  ["product_snapshots", `SELECT COUNT(*) AS n FROM product_snapshots WHERE id LIKE '${ID_PREFIX}%'`],
  ["pairs", `SELECT COUNT(*) AS n FROM pairs WHERE id LIKE '${ID_PREFIX}%'`],
  ["assignments", `SELECT COUNT(*) AS n FROM assignments WHERE id LIKE '${ID_PREFIX}%'`],
  ["judgments", `SELECT COUNT(*) AS n FROM judgments WHERE id LIKE '${ID_PREFIX}%'`],
  ["arbitrations", `SELECT COUNT(*) AS n FROM arbitrations WHERE id LIKE '${ID_PREFIX}%'`],
  ["gold_labels(active)", `SELECT COUNT(*) AS n FROM gold_labels WHERE id LIKE '${ID_PREFIX}%' AND active = 1`],
];
const counts = d1Query("counts", COUNT_TABLES.map(([, q]) => q).join(";\n") + ";");
console.log("== demo row counts ==");
counts.forEach((result, i) => console.log(`  ${COUNT_TABLES[i][0]}: ${result[0].n}`));

const progress = d1Query("progress", `
SELECT r.name, r.status AS round_status, p.status AS pair_status, COUNT(*) AS n
FROM eval_rounds r JOIN pairs p ON p.round_id = r.id
WHERE r.id IN ('${R1_ID}', '${R2_ID}')
GROUP BY r.id, p.status ORDER BY r.name, p.status;
`)[0];
console.log("== round progress ==");
for (const row of progress) console.log(`  ${row.name} [${row.round_status}] ${row.pair_status}: ${row.n}`);

const fpCheck = d1Query("fpcheck", `
SELECT COUNT(*) AS reused_fp_match
FROM pairs p2
JOIN product_snapshots s2 ON p2.snapshot_id = s2.id
JOIN pairs p1 ON p1.round_id = '${R1_ID}' AND p1.query_id = p2.query_id AND p1.product_id = p2.product_id
JOIN product_snapshots s1 ON p1.snapshot_id = s1.id
WHERE p2.round_id = '${R2_ID}' AND p2.status = 'finalized' AND s1.fingerprint = s2.fingerprint;
`)[0];
console.log(`== fingerprint check == reused pairs with matching R1 fingerprint: ${fpCheck[0].reused_fp_match} (expect 17)`);

// Sanity assertions on the verified numbers.
const flat = Object.fromEntries(progress.map((r) => [`${r.name}|${r.pair_status}`, r.n]));
const expect = {
  "v1.1 基线|finalized": 24,
  "v1.2 排序实验|finalized": 17,
  "v1.2 排序实验|invalidated": 4,
  "v1.2 排序实验|pending": 3,
};
for (const [k, v] of Object.entries(expect)) {
  if (flat[k] !== v) throw new Error(`progress mismatch: ${k} = ${flat[k]}, expected ${v}`);
}
if (fpCheck[0].reused_fp_match !== 17) throw new Error("fingerprint match count != 17");
console.log("all verification checks passed.");

// Best-effort health check (server keeps running with the new data).
try {
  const res = await fetch("http://localhost:8787/api/health");
  console.log(`health: ${res.status} ${await res.text()}`);
} catch {
  console.log("health: dev server not reachable (start it with pnpm --filter worker dev)");
}
