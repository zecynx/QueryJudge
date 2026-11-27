# M6 搜索接入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 通用 REST 连接器接入用户自己的搜索系统：SearchSource 配置（endpoint + 认证 + 请求模板 + JSONPath 响应映射）、凭证 AES-256-GCM 加密落库、预置模板（通用 REST / Elasticsearch / Solr）、创建轮次时经 Queues 异步对 query 集逐条抓取 Top-N 落库为快照与 pair，失败可重试——文件导入兜底保持不变。

**Architecture:** 新增 search_sources 表（凭证字段加密）与 fetch_jobs 表（逐 query 抓取状态机）；REST 连接器为纯函数核心（模板渲染 + 路径解析）+ fetch 执行层；抓取走 `search-fetch` 队列（一 query 一消息，幂等消费）；消费者复用 M2 导入的 pair/快照持久化路径，全部完成后自动跑 M3 复用检测并推进轮次 collecting→draft。

**Tech Stack:** 同 M1-M5 + Cloudflare Queues（wrangler.toml 声明 producer/consumer，本地 miniflare 闭环）。

**Spec:** `docs/2026-11-25-search-relevance-evaluation-design.md`（§5 搜索接入（行 100-105）、§6.6/§66 队列约束、§7 search_sources/eval_rounds、§11 凭证加密、§12-M6 出口标准、§13-2）

## Global Constraints

- **连接器通用性（决定 2）**：不为单一引擎写死适配器。SearchSource 字段：`{ id, project_id, name, type: 'generic'|'elasticsearch'|'solr', endpoint, auth_config(json 加密), request_tpl(json), response_map(json), created_at, updated_at }`。
- **请求模板**：`{ method: 'GET'|'POST', path: string（可含 {{query}}）, headers: Record<string,string>（值可含 {{query}}）, query_params: Record<string,string>（值可含 {{query}}|{{size}}|{{offset}}）, body: string|null（模板，可含 {{query}}|{{size}}|{{offset}}）}`。占位符：`{{query}}`=query 文本（URL 编码后）、`{{size}}`=top_n、`{{offset}}`=0（M6 不翻页）。
- **响应映射**：`{ items: string, fields: { product_id: string, title?: string, category?: string, image_url?: string, price?: string, attrs?: Record<string,string> } }`——路径为**最小 JSONPath 子集**：`$.a.b[0].c`、`$.a[*].b`、`$['key']`；不引入 JSONPath 依赖库，自实现 resolver（~40 行，文档注明子集范围）。items 必填且须解析为数组；fields.product_id 必填；其余字段缺失 → null。rank = items 数组下标 +1。
- **凭证加密**：`auth_config: { type: 'none'|'header'|'query', name: string, value: string }`——value 用 AES-256-GCM 加密后落库（`enc:v1:<base64(iv)>:<base64(ct+tag)>`），主密钥来自 `env.CREDENTIAL_KEY`（32 字节 hex 或 base64）；**未配置密钥时写操作 503 `encryption_not_configured`（fail-closed）**；读回用于抓取时内存解密，API 响应永远只回脱敏值（`{"type","name","value":"••••"}`）；密钥不落 D1、不落日志、不进测试断言。
- **队列**：wrangler.toml 声明 `search-fetch` producer（binding `SEARCH_FETCH`）+ consumer（max_batch_size 10, max_retries 3）。一 query 一消息 `{ round_id, query_id }`；消费幂等：fetch_job 已 success → 跳过；每条消息内错误不外抛（记 fetch_job failed 并 ack），仅系统性异常外抛重投；attempts ≥3 → 永久 failed。
- **抓取流程**：轮次创建（指定 search_source_id + top_n 默认 20 存 rounds.config）→ 为 query 集每个 query 建 fetch_job(pending) 并投递消息 → 轮次 status='collecting' → 消费者逐 query 抓取、经**与 import-results 相同的持久化路径**（快照去重 + pair 创建——抽共享函数，禁止第二份实现）→ fetch_job 置 success/failed → 最后一个 pending 清零时：跑 `detectReuse` + 轮次推进 collecting→draft（全部失败也推进，draft 轮次可有 0 pair——start 的 no_pairs 守卫兜底）。**collecting 轮次不可 start**（409 `round_collecting`）。
- **重试**：`POST /api/rounds/:id/fetch/retry`（PM/admin，轮次 collecting 或 draft）→ 把 failed 的 fetch_job 重置 pending 并重新投递（attempts 不清零——永久失败的须先重置 attempts；响应 `{ retried }`）。
- **进度**：progress 端点扩展 `fetch: { total, pending, success, failed }`（无 fetch_jobs 的轮次返回 null）。
- **预置模板**：后端常量导出三套模板（generic/elasticsearch/solr 的 request_tpl+response_map 示例），`GET /api/search-source-templates`（登录即可）返回；前端新建搜索源时一键填充。
- 文件导入路径（M2/M3）行为完全不变；既有 M1-M5 测试不回退；Conventional Commits；TDD；前端文案全走语言包。

## Review Focus

1. **凭证安全**：加密→落库→解密抓取往返正确；API 响应/错误消息/日志任何路径不含明文 value；未配密钥 fail-closed；脱敏值固定为 `••••`（不回显长度与前后缀——防长度泄露）。
2. **连接器健壮性**：非 200（4xx/5xx → failed 含状态码）、非 JSON 响应、items 路径不存在/非数组、items 空数组（合法→该 query 0 pair）、fields 各字段缺失、product_id 重复（同 query 内去重）。
3. **幂等与持久化同源**：同一消息重复消费不产生重复 pair/快照；消费者与 import-results 走同一持久化函数（代码级同源，非行为相似）。
4. **部分失败可恢复**：10 query 中 3 失败 → 轮次推进 draft 且 7 query 有 pair → retry 后 3 个补齐 → reuse 检测只对新 pair 增量执行。
5. **模板正确性**：用典型 ES（`hits.hits[*]._source`）与 Solr（`response.docs[*]`）响应 fixture 验证预置模板可正确提取。

---

### Task 1: 迁移 0007 + fetch_jobs 状态表

**Files:**
- Modify: `packages/worker/src/db/schema.ts`（search_sources 表）、`packages/worker/src/db/schema-judging.ts`（fetch_jobs 表；eval_rounds 加 `search_source_id text null`；round status 枚举注释加 'collecting'）
- Create: `packages/worker/drizzle/0007_*.sql`
- Test: `packages/worker/test/schema-judging.test.ts`（追加）

**Interfaces:**
- Produces:
  - `search_sources`: id pk, project_id→projects, name text notnull, type text notnull（'generic'|'elasticsearch'|'solr'）, endpoint text notnull, auth_config text notnull（加密后 JSON）, request_tpl text notnull（JSON）, response_map text notnull（JSON）, created_at, updated_at
  - `fetch_jobs`: id pk, round_id→eval_rounds, query_id→queries, status text notnull default 'pending'（'pending'|'success'|'failed'）, attempts integer notnull default 0, error text null, created_at, updated_at；唯一 `(round_id, query_id)`
  - eval_rounds.search_source_id（nullable FK→search_sources）；round status TS 枚举加 'collecting'

- [ ] **Step 1: 写失败测试**：新表读写；search_source_id 可空 FK；fetch_jobs 唯一约束；status 枚举扩展。
- [ ] **Step 2-4:** 跑失败 → drizzle-kit generate（检查产出——若对 eval_rounds 生成表重建须人工核对数据保留）→ 应用 → 跑通过（M1-M5 不回退）
- [ ] **Step 5: 提交** — `feat: add search source and fetch job schema`

---

### Task 2: 凭证加密服务

**Files:**
- Create: `packages/worker/src/crypto/credentials.ts`
- Test: `packages/worker/test/credentials.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export async function encryptCredential(key: CryptoKey, plaintext: string): Promise<string>; // 'enc:v1:<b64 iv>:<b64 ct>'
  export async function decryptCredential(key: CryptoKey, stored: string): Promise<string>; // 格式错误抛 CredentialError
  export async function loadCredentialKey(env: { CREDENTIAL_KEY?: string }): Promise<CryptoKey | null>; // hex(64) 或 base64(44) → AES-GCM key；未配置 → null
  export function maskAuthConfig(auth: { type: string; name: string; value: string }): { type: string; name: string; value: string }; // value 恒 '••••'（type='none' 时 name/value 可为 ''）
  ```
- WebCrypto `crypto.subtle`（Workers 原生）；iv 12 字节随机。

- [ ] **Step 1: 写失败测试**：往返正确；篡改密文解密失败；hex/base64 两格式密钥加载；未配置 → null；mask 恒 `••••` 不含原值任何子串。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add AES-256-GCM credential encryption service`

---

### Task 3: REST 连接器（模板渲染 + 响应映射 + 抓取执行）

**Files:**
- Create: `packages/worker/src/connector/rest.ts`
- Test: `packages/worker/test/connector.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface FetchProductsRequest { endpoint: string; auth: { type: 'none'|'header'|'query'; name: string; value: string }; requestTpl: unknown; responseMap: unknown; queryText: string; topN: number; }
  export interface FetchedProduct { product_id: string; title: string | null; category: string | null; image_url: string | null; price: string | null; attrs: Record<string, unknown> | null; rank: number; }
  export async function fetchProducts(fetchFn: typeof fetch, req: FetchProductsRequest): Promise<FetchedProduct[]>; // 10s 超时 AbortController；非 200/非 JSON/映射失败抛 ConnectorError（含 HTTP 状态或解析原因）；同 query 内 product_id 重复去重（保首个）
  export function resolvePath(data: unknown, path: string): unknown; // 最小 JSONPath 子集
  export function renderTemplate(tpl: string, vars: Record<string, string>): string; // {{var}} 替换
  ```
- 模板/映射的 zod 校验（Task 4 CRUD 复用同一 schema）。

- [ ] **Step 1: 写失败测试**：renderTemplate/resolvePath 单测（含 `[*]`、 `[0]`、`['key']`、不存在路径 → undefined）；fetchProducts 用 stub fetchFn（不依赖网络）——GET query_params 渲染、POST body 渲染、auth header/query 两型、非 200 → ConnectorError 含状态码、非 JSON、items 非数组、空数组合法、字段缺失 → null、重复 product_id 去重、rank 序号；ES 与 Solr 典型响应 fixture（Review Focus 5 的数据层）。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add generic REST search connector`

---

### Task 4: SearchSource CRUD + 模板 + 连接测试 API

**Files:**
- Create: `packages/worker/src/routes/search-sources.ts`、`packages/worker/src/connector/presets.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/search-sources.test.ts`

**Interfaces:**
- Consumes: Task 2 加密服务、Task 3 连接器与 zod schema
- Produces:
  - `GET /api/search-source-templates`（登录）→ `{ templates: [{ type, name, request_tpl, response_map }] }`（三套预置）
  - `GET /api/projects/:id/search-sources`（PM/admin）→ 列表（auth_config 脱敏）
  - `POST /api/projects/:id/search-sources`（PM/admin）body 含完整配置（zod 校验；auth.value 明文进、加密落库；未配 CREDENTIAL_KEY 且 auth.type≠'none' → 503）→ 返回脱敏对象
  - `PATCH /api/projects/:id/search-sources/:sid`（PM/admin；auth.value 省略 → 保留旧值；提供 → 重新加密）
  - `DELETE /api/projects/:id/search-sources/:sid`（被轮次引用 → 409 `source_in_use`）
  - `POST /api/projects/:id/search-sources/:sid/test`（PM/admin）body `{ query_text }` → 用 Task 3 连接器真实抓取一次 → `{ ok: true, count, sample: 前 3 条 }` | `{ ok: false, error }`（超时 10s；错误不含凭证）
- 全部响应脱敏（Review Focus 1）；错误消息不含 auth.value。

- [ ] **Step 1: 写失败测试**：CRUD 全流程 + 脱敏断言（响应 JSON 字符串不含明文）；PATCH 保留/替换凭证两路径；DELETE 引用 409；test 端点 stub fetch 的 ok/fail 两路（fetch 注入方式见 Task 3 fetchFn——路由层同样需要可注入，建议模块级 `let fetchImpl = fetch` 可替换或经 env 注入，报告中说明选择）；rater 403；跨租户 404。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add search source management API with presets`

---

### Task 5: 队列抓取消费者 + 轮次创建接入

**Files:**
- Modify: `packages/worker/wrangler.toml`（queues 声明）、`packages/worker/src/index.ts`（导出 queue handler）、`packages/worker/src/routes/rounds.ts`（创建轮次支持 search_source_id；start 守卫 collecting）
- Create: `packages/worker/src/judging/fetch-consumer.ts`、`packages/worker/src/judging/persist-pairs.ts`
- Modify: `packages/worker/src/routes/rounds.ts` import-results（持久化抽共享函数）
- Test: `packages/worker/test/fetch-consumer.test.ts`、`packages/worker/test/rounds.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1 schema、Task 2 解密、Task 3 连接器、Task 4 search source 读取
- Produces:
  - `persistQueryResults(db, round, query, items: FetchedProduct[]): Promise<{ pairsCreated: number }>`——从 import-results 抽出的单 query 持久化路径（快照去重 + pair 创建）；import-results 重构为逐 query 调用它（行为不变，既有测试不回退）。
  - 消费者 `handleFetchBatch(env, batch)`：逐消息 `{ round_id, query_id }` → 幂等检查（job 已 success 跳过）→ 解密凭证 → fetchProducts → persistQueryResults → job success；错误 → attempts+1，<3 置 failed（可重试）并 ack，≥3 置 failed 永久；每次消息后检查轮次 pending 清零 → `detectReuse` + status collecting→draft。
  - 创建轮次扩展：`POST /api/projects/:id/rounds` body 增加可选 `search_source_id` + `top_n`（默认 20，1-100）——提供时校验源属该项目 → 轮次 status='collecting' + 建 fetch_jobs + 投递消息；响应 201（轮次对象含 status collecting）。无 source 时行为同 M2（draft 空轮次等导入）。**source 与文件导入互斥**：collecting 轮次调 import-results → 409 `round_collecting`；start 对 collecting → 409 `round_collecting`。
  - progress 扩展 `fetch: { total, pending, success, failed } | null`。
- 测试：消费者用直接调用 handleFetchBatch（构造 mock batch + env）+ stub fetch；队列投递用 mock SEARCH_FETCH binding（send 记录消息）。

- [ ] **Step 1: 写失败测试**：创建轮次（source）→ collecting + jobs + 消息投递断言；消费成功路径（快照/pair 落库与 import 同源——与 import-results 结果结构一致）；幂等重投；失败 attempts 递增与 ≥3 永久失败；pending 清零 → detectReuse 跑过（复用 pair 定稿）+ 状态 draft；全部失败也推进 draft；collecting 的 start/import 409；progress.fetch 计数；无 source 轮次行为不变。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add queue-based search result fetching`

---

### Task 6: 失败重试 API

**Files:**
- Modify: `packages/worker/src/routes/rounds.ts`
- Test: `packages/worker/test/fetch-consumer.test.ts`（追加）

**Interfaces:**
- Produces: `POST /api/rounds/:id/fetch/retry`（PM/admin；轮次 collecting 或 draft 否则 409）→ failed 的 fetch_jobs 重置（status='pending', attempts=0, error=null）+ 重新投递 → `{ retried: number }`；retried=0 时不投递；重置后轮次若 draft 且有 pending job → 回 collecting（重试完成后再次推进 draft 并重跑 reuse 检测——消费者已有此逻辑，复用）。

- [ ] **Step 1: 写失败测试**：Review Focus 4 全链（10 query 3 失败 → draft 7 pair → retry → 3 补齐 → 复用检测增量执行）；无 failed → `{ retried: 0 }`；非 collecting/draft 409；rater 403。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add fetch retry for failed queries`

---

### Task 7: 前端——搜索源管理 + 轮次向导接源 + 抓取进度

**Files:**
- Create: `packages/web/src/pages/SearchSourcesPage.vue`
- Modify: `packages/web/src/router.ts`、`packages/web/src/pages/ProjectDetailPage.vue`（入口）、`packages/web/src/components/RoundCreateWizard.vue`（数据源选择：上传文件 | 搜索源）、`packages/web/src/pages/RoundDetailPage.vue`（collecting 进度 + 失败重试）、`packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- Consumes: Task 4/5/6 API
- Produces: 搜索源 CRUD 页（列表 + 新建/编辑对话框：类型选择（三模板一键填充 request_tpl/response_map 的 JSON 编辑区 + 常用字段表单化）、endpoint、认证类型/名称/值（编辑时留空=不变）、**测试连接**按钮（输入 query 试抓显示前 3 条））；轮次向导第一步选数据源（默认上传文件；选搜索源时展示源下拉 + top_n 输入）；轮次详情 collecting 态：抓取进度条（success/total + failed 计数 + "重试失败"按钮（failed>0 且可操作时））。

- [ ] **Step 1: 实现**（无单测要求；文案全走语言包 `page.searchSources.*`、`page.roundWizard.*`、`page.roundDetail.fetch.*`）
- [ ] **Step 2: 验证** `pnpm -r test` 绿 + `pnpm --filter web build` 绿
- [ ] **Step 3: 提交** — `feat: add search source management and fetch progress UI`

---

### Task 8: 端到端走查 + 文档

**Files:**
- Modify: `README.md`（M6 功能节：连接器配置指南、预置模板、凭证加密部署注意（CREDENTIAL_KEY secret）、队列拓扑、重试语义）；可能 `.dev.vars.example`

**Interfaces:**
- Produces: 走查证据——本地起 stub 搜索服务（node http 模拟 ES 响应）→ 配源（ES 模板）→ 测试连接 → 建轮次（5 query）→ 观察 collecting→draft 全链（含 1 个 query 故意 500 验证部分失败 → retry 恢复）→ reuse 检测计数正确 → 与文件导入轮次行为一致性抽查。

- [ ] **Step 1: 走查**（证据存 `.superpowers/sdd/.../walkthrough/`）
- [ ] **Step 2: README + .dev.vars.example + 提交** — `docs: add M6 search source walkthrough evidence and readme`

---

## Self-Review 记录

- **Spec 覆盖**：§5（连接器/模板/Top-N/队列）→ T3/4/5/7；§66 队列约束 → T5；§11 凭证加密 → T2/4；出口标准（配置模板后创建轮次自动抓结果）→ T5/7/8 走查 ✅
- **类型一致性**：fetchProducts/persistQueryResults/handleFetchBatch 签名跨任务一致；persistQueryResults 由 import-results 与 consumer 共用（Review Focus 3）✅
- **Review Focus 落点**：1→T2/4；2→T3；3→T5 同源重构 + 幂等测试；4→T6；5→T3 fixture + T4 模板 ✅
- **已知限制**：不翻页（offset 恒 0）；响应映射为 JSONPath 子集；无死信队列（attempts 上限后人工 retry）；test 端点的 fetch 注入方式由实现者选择并在报告说明；M6 不做队列消费指标的告警（Cron 告警属 M8）。
