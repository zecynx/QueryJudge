# M8 绩效 + 打磨 + 发布 v1.0.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 收官里程碑：绩效报表（标注员/仲裁员/LLM 评分员三视角 + CSV）、审计日志（§11 清单全覆盖）、项目全量导出（JSONL archive）+ 权威标签 CSV、Cron 自愈（assignment 过期回收 + 楔住 pair 恢复）、backlog 分诊修复、发布打磨（LICENSE/部署文档/v1.0.0）。

**Architecture:** audit_logs 单表 + 埋点助手（各路由事务内写入）；绩效为读取端实时计算（沿用 M5"不落缓存表"先例）；导出同步生成（tar.gz 经 Workers 原生 CompressionStream，小团队规模，超限 413）；Cron 每小时扫过期 assignment 与楔住 pair；开放 API（API token）明确延后 v1.1。

**Tech Stack:** 同 M1-M7 + Cron Triggers（scheduled handler）+ CompressionStream（gzip）。

**Spec:** `docs/2026-11-25-search-relevance-evaluation-design.md`（§1 反目标#1 全量导出、§6.4 绩效、§8 API 概要、§10 Cron、§11 审计、§12-M8 出口标准）

## Global Constraints

- **审计（§11）**：新表 `audit_logs: { id, tenant_id, project_id null, user_id null, action, entity, entity_id null, detail(json) null, created_at }`；索引 `(tenant_id, created_at)`、`(project_id, created_at)`。埋点动作（action 字符串精确值）：`judgment.submit`、`arbitration.submit`、`invalidation.rejudge`、`invalidation.reuse`（豁免）、`breaker.suspend`、`project.update`、`search_source.create/update/delete`、`llm_config.create/update/delete`、`golden_task.create/deactivate`、`round.create/start`、`export.project`、`export.labels`、`member.invite/reset_password`。写入助手 `auditLog(db, { tenantId, projectId?, userId?, action, entity, entityId?, detail? })`——**与业务写同事务/同 batch 或紧随其后（best-effort 不阻塞主流程：审计写失败 console.error 不影响业务响应）**；detail 不存敏感值（凭证、密码哈希）。查询端点 `GET /api/projects/:id/audit-logs?action=&entity=&from=&to=&page=`（PM/admin，每页 50，按 created_at desc）。
- **绩效（§6.4）**：`GET /api/projects/:id/performance?from=&to=&round_id=`（PM/admin；from/to 为 unix 秒，按 judgments.created_at 过滤）。返回三块：
  - `raters[]`：`{ user_id, name, completed（submitted initial+resample assignments 数）, daily_avg（completed / 活跃天数——有提交的自然日去重计数，0 天除数防护）, agreement_rate（其 initial 票所在 pair 双票一致数 / 其双票已齐 initial 票数，null 当分母 0）, overturned_rate（其票所在 pair 进仲裁且仲裁 grade≠其 grade 数 / 其被仲裁 pair 数）, resample_overturned_rate（其票所在定稿 pair 被 resample 且 overturned 数 / 其被重评 pair 数）, golden_accuracy（golden_results correct 均值） }`
  - `arbitrators[]`：`{ user_id, name, arbitrated（arbitrations 数）, upheld_rate（其仲裁 pair 被 resample 且 overturned=0 数 / 其被重评仲裁 pair 数，null 当分母 0） }`
  - `llm_judges[]`（per llm_config）：`{ llm_config_id, name, model, judged（source='llm' 票数）, overturned_rate（其票所在 pair 进仲裁且仲裁≠其 grade / 其被仲裁 pair 数）, final_agreement_rate（其票 grade == 该 pair 定稿 grade 数 / 其票所在已定稿 pair 数） }`——定稿 grade 复用 resolveRoundGrades 的推导口径。
  - `GET /api/projects/:id/performance.csv`：同参数，CSV（UTF-8 BOM，三段分块标题行）。率值保留 3 位小数；null 输出空。
- **全量导出（§1 反目标#1、§8）**：`GET /api/projects/:id/export`（PM/admin）→ tar.gz 同步生成：每实体一个 JSONL 文件（queries、product_snapshots、eval_rounds、pairs、assignments、judgments、arbitrations、golden_tasks、golden_results、gold_labels 含历史版本、search_sources **脱敏**、llm_configs **脱敏**、resample_records、fetch_jobs、llm_jobs、llm_calibration_runs、llm_calibration_items、audit_logs）+ `manifest.json`（版本、导出时间、实体计数）。tar 手写（~80 行，USTAR）；gzip 经 `CompressionStream('gzip')`；**凭证字段导出密文原文并 manifest 标注 `credentials: "encrypted"`**（导出包流转不泄明文；无明文密钥导出——文档说明换实例需重录凭证）。总响应 >20MB → 413 `export_too_large`（v1 小团队规模声明；异步 R2 导出留 backlog）。导出写审计 `export.project`。
- **标签 CSV**：`GET /api/projects/:id/labels.csv`（登录即可）——active gold labels：query_text, product_id, grade, source, version, updated_at。写审计 `export.labels`。
- **Cron（经用户裁决只做回收与恢复）**：wrangler.toml `crons = ["7 * * * *"]`（每小时第 7 分）；index.ts 加 `scheduled` handler：
  - **assignment 过期回收**：`assignments.status='assigned'` 且 `assigned_at < now - 24h`（常量 ASSIGNMENT_TTL_HOURS=24）→ 置 `expired`（pair 若因 hvr 未满缺票则自然被重新派出——回收不改 pair 状态，派单查询只看 submitted 票 + assigned 名额占用：检查 tasks.ts 的名额计算是否把 expired 计入——expired 应释放名额）。golden/exam assignment 不过期（kind 守卫）。
  - **楔住 pair 恢复**（M2 backlog）：assignment submitted 但 pair 无对应 judgment（提交 insert 与决议间崩溃）→ 由该 assignment 重放决议（补 judgment 不可能——理由不可知；改为把 assignment 置回 assigned 让评分员重答？裁决：**置回 assigned 重答**——评分员看到自己未完成的任务重新作答，幂等安全）。打印 console.warn 计数。
  - 两扫描都写审计（`cron.assignment_expire`、`cron.pair_unwedge`，detail 含计数）。
- **backlog 分诊**（T6/T7 修这些，其余保持 park）：
  - T6 正确性：M3 仲裁唯一索引（`arbitrations.pair_id` partial unique——迁移 0011）、M4 resample_records 唯一约束 `(pair_id)` 或去重兜底（读码后选最小修法）、M5 compare a==b → 400、M5 metrics partial 措辞改中性（前端文案）、M6 finalize 残局（retry 端点对 collecting 且无 retryable job 的轮次补触发 finalize——一行）、M2 并发定稿 500（**先验证 M7 claim 守卫是否已隐式修复**——是则测试钉死后关闭条目）。
  - T7 前端 UX：M6 collecting 轮询错误态收敛（连续失败 3 次 stopPolling）、M2 members 路由级角色守卫、M2 gradeHint 动态化（读项目 levels）、M5 翻案/失效处置后报表联动刷新（QcPanel/InvalidationQueue emit 同刷）、M1 zod 错误格式统一 hook。
- **发布打磨（T8）**：LICENSE = **AGPL-3.0**（用户裁决：后续对企业双许可收费）；三包 version 改 1.0.0；CHANGELOG.md（M1-M8 汇总）；README 重组为开源门面：特性矩阵、截图位（留占位）、快速开始（wrangler deploy 一条命令 + secret 配置清单）、部署指南（D1/队列/cron 创建、CREDENTIAL_KEY、迁移 --remote）、接入指南（REST 连接器配置、文件导入格式、LLM 评分员接入）、架构总览、CONTRIBUTING 简版（含 CLA 一句：贡献即同意按项目双许可条款授权）；CONTRIBUTING.md。
- 既有 M1-M7 行为与测试不回退；Conventional Commits；TDD；前端文案全走语言包（zh-CN）。

## Review Focus

1. **审计完整性**：§11 清单每个动作都有埋点且 detail 不含敏感值（逐 action 对照端点代码抽查）；审计写失败不影响业务响应（不 propagate）。
2. **绩效口径**：每个率值的分母为 0 → null（不是 NaN/0）；round_id 过滤与 from/to 组合正确；LLM 评分员的"定稿 grade"与 resolveRoundGrades 口径一致。
3. **导出安全性**：search_sources/llm_configs 导出为密文（含无明文抽查）；tar.gz 可解（校验和/文件名/JSONL 逐行可解析）；多租户隔离（导出只含本项目+本租户行）。
4. **Cron 幂等**：重复触发不重复处理（expired 置位幂等、楔住恢复幂等）；不碰 llm_jobs/fetch_jobs（各自有 retry 通道）。
5. **backlog 修复的回归面**：每条修复带覆盖测试；M7 终审的 claim/自愈/守卫语义不回退。

---

### Task 1: 迁移 0010 audit_logs + 审计助手 + 全埋点 + 查询端点

**Files:**
- Modify: `packages/worker/src/db/schema.ts`（audit_logs）
- Create: `packages/worker/drizzle/0010_*.sql`、`packages/worker/src/audit/log.ts`、`packages/worker/src/routes/audit.ts`
- Modify（埋点）: routes/judgments.ts、arbitration.ts、invalidations.ts、golden.ts（breaker.suspend 在 qualification.ts 触发点）、projects.ts、search-sources.ts、llm-configs.ts、rounds.ts（create/start）、members.ts（invite/reset）、`packages/worker/src/index.ts`（挂载）
- Test: `packages/worker/test/audit.test.ts`

**Interfaces:**
- Produces:
  - `audit_logs` 表（字段与索引见 Global Constraints）
  - `auditLog(db, entry: { tenantId: string; projectId?: string; userId?: string; action: string; entity: string; entityId?: string; detail?: unknown }): Promise<void>`——best-effort（内部 try/catch + console.error，不抛）
  - `GET /api/projects/:id/audit-logs`（PM/admin；分页 page 从 1 起每页 50；action/entity/from/to 过滤；响应 `{ logs: [...], total, page, pages }`）
  - 15 个 action 埋点（精确字符串见 Global Constraints）

- [ ] **Step 1: 写失败测试**：表读写+索引；每个埋点动作触发后 audit_logs 有对应行（抽查 6 个代表性动作：judgment.submit、arbitration.submit、invalidation.reuse、llm_config.update、round.start、member.invite）；detail JSON 结构；查询端点筛选/分页/跨租户 404/rater 403；审计写失败不阻塞业务（mock db 故障路径——注入失败确认业务响应仍 200）
- [ ] **Step 2-4:** 失败 → 实现（drizzle-kit generate 0010 纯 CREATE）→ 通过（637 基线不回退）
- [ ] **Step 5: 提交** — `feat: add audit logging`

---

### Task 2: 绩效计算 + 端点 + CSV

**Files:**
- Create: `packages/worker/src/judging/performance.ts`、`packages/worker/src/routes/performance.ts`
- Modify: `packages/worker/src/index.ts`（挂载）
- Test: `packages/worker/test/performance.test.ts`

**Interfaces:**
- Consumes: judgments/arbitrations/golden_results/resampleRecords/assignments/llm_configs；resolveRoundGrades 的口径（LLM final_agreement 用同推导）
- Produces:
  - `computePerformance(db, projectId, filter: { from?: number; to?: number; roundId?: string }): Promise<PerformanceReport>`（三块结构见 Global Constraints）
  - `GET /api/projects/:id/performance`（PM/admin）与 `GET /api/projects/:id/performance.csv`（同参，CSV + BOM）
  - 率值分母 0 → null；CSV null 输出空、率 3 位小数

- [ ] **Step 1: 写失败测试**：两 rater + 一仲裁员 + 一 llm_config 的混合数据（一致/分歧/仲裁推翻/重评翻案/黄金题对错各覆盖）→ 六指标逐一核对；分母 0 → null；from/to/round_id 过滤；CSV 格式（BOM、三段、小数位）；跨租户 404；rater 403
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add performance reports`

---

### Task 3: 绩效前端页

**Files:**
- Create: `packages/web/src/pages/PerformancePage.vue`
- Modify: router、ProjectDetailPage（报表区入口）、locales/zh-CN.ts
- Test: 无单测；`pnpm -r test` + build 绿

**Interfaces:**
- Consumes: Task 2 两端点
- Produces: `/projects/:id/performance`（PM/admin）：筛选条（时间范围 + 轮次下拉 + CSV 下载按钮）+ 三排行榜表（标注员六指标/仲裁员两指标/LLM 评分员——名称+模型+三指标，null 显示 `—`）

- [ ] **Step 1:** 实现页面 + 筛选 + CSV 下载（Blob）
- [ ] **Step 2:** 路由/入口/语言包
- [ ] **Step 3:** 验证绿 → **Step 4: 提交** — `feat: add performance page`

---

### Task 4: 全量导出 + 标签 CSV

**Files:**
- Create: `packages/worker/src/export/tar.ts`（USTAR 手写）、`packages/worker/src/export/project-export.ts`、`packages/worker/src/routes/export.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/export.test.ts`

**Interfaces:**
- Consumes: T1 审计（export.project/export.labels 埋点）
- Produces:
  - `GET /api/projects/:id/export`（PM/admin）→ `application/gzip` tar.gz（实体清单见 Global Constraints；manifest.json；>20MB → 413 `export_too_large`）
  - `GET /api/projects/:id/labels.csv`（登录即可；UTF-8 BOM）
  - `buildTar(files: Array<{ name: string; content: string }>): Uint8Array`（USTAR：512 头 + 内容 padding + 双零块结尾；校验和正确）

- [ ] **Step 1: 写失败测试**：造项目全量数据 → 导出 → 解 tar（手写最小解包或逐 512 块解析）→ 每文件 JSONL 逐行可解析、行数与库内一致；**search_sources/llm_configs 行全文检索无明文凭证**（值为 enc:v1: 密文）；manifest 计数正确；labels.csv 列与内容；跨租户 404；413 路径（mock 超限——可注入小阈值常量做测试缝）
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add project export`

---

### Task 5: Cron 自愈（assignment 过期回收 + 楔住 pair 恢复）

**Files:**
- Create: `packages/worker/src/judging/recovery.ts`
- Modify: `packages/worker/src/index.ts`（scheduled handler）、`packages/worker/wrangler.toml`（crons）
- Test: `packages/worker/test/recovery.test.ts`

**Interfaces:**
- Produces:
  - `runHourlyRecovery(db, now): Promise<{ expiredAssignments: number; unwedgedPairs: number }>`（纯逻辑，scheduled handler 调用 + 全租户扫描——cron 无租户上下文，逐租户处理）
  - `ASSIGNMENT_TTL_HOURS = 24`
  - scheduled handler：`async scheduled(event, env, ctx) { ctx.waitUntil(...) }`
  - 埋点 `cron.assignment_expire` / `cron.pair_unwedge`（复用 T1 auditLog；detail=计数）

- [ ] **Step 1: 写失败测试**：超龄 assigned initial assignment → expired 且名额释放（tasks/next 能再派该 pair）；未过期不动；golden/exam kind 不动；楔住 pair（assignment submitted 无 judgment）→ assignment 回 assigned（评分员重答）；正常 pair 不动；幂等（二次运行计数 0）；scheduled handler 经 miniflare 触发（或直接调函数——miniflare scheduled 支持则端到端）
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add hourly recovery cron`

---

### Task 6: backlog 分诊修复波 A（正确性）

**Files:** 视各条而定（仲裁/resample/metrics/rounds/前端文案）
**Test:** 各条带覆盖测试

逐条修（每条一个 commit）：
1. M3：`arbitrations.pair_id` partial unique 索引（迁移 0011）——并发仲裁幂等兜底
2. M4 resample_records 重复：读码后最小修法（优先 pair_id 唯一索引；与现有恢复路径冲突则 M5 式取最新去重兜底）
3. M5 compare a==b → 400 `invalid_params`
4. M5 metrics partial 措辞改中性"按已定稿 X/Y 对计算"（前端语言包）
5. M6 finalize 残局：fetch/retry 端点对 collecting 且无 retryable job 的轮次补触发 `finalizeRoundIfComplete`
6. M2 并发定稿 500：**先验证 M7 claim 守卫是否已隐式修复**——写并发测试证明幂等 200/恰一个金标版本；已修则关条目，未修则补守卫

- [ ] **Step 1-6:** 逐条 TDD + commit（`fix: ...`）
- [ ] **Step 7:** 全量测试绿 → 更新 docs/backlog.md（勾掉已修条目）

---

### Task 7: backlog 分诊修复波 B（前端 UX）

**Files:** 视各条而定（web 包）

逐条修（每条一个 commit）：
1. M6：collecting 轮询连续失败 3 次 stopPolling + 错误提示带手动重试
2. M2：members 页路由级角色守卫（rater 访问 → 无权限提示页而非空页）
3. M2：gradeHint 动态化（读项目 grading levels 而非硬编码 0-3）
4. M5：翻案/失效处置后报表与对比面板联动刷新
5. M1：zod 校验失败响应统一为 `{ error: "invalid_params", ... }`（zValidator 全局错误 hook；**核对所有前端错误处理不依赖旧格式**）

- [ ] **Step 1-5:** 逐条修 + commit；验证 `pnpm -r test` + build 绿
- [ ] **Step 6:** 更新 docs/backlog.md（勾掉已修条目）

---

### Task 8: 发布打磨（LICENSE/版本/文档）

**Files:**
- Create: `LICENSE`（AGPL-3.0 全文）、`CHANGELOG.md`、`CONTRIBUTING.md`
- Modify: `README.md`（重组）、三包 `package.json` version → 1.0.0

- [ ] **Step 1:** LICENSE（AGPL-3.0 官方全文，版权行 `Copyright (c) 2026 RelevanceEvaluation contributors`）
- [ ] **Step 2:** README 重组（结构：项目简介+特性矩阵 → 快速开始（wrangler deploy + secret 清单）→ 部署指南（D1/队列/cron/迁移 --remote/CREDENTIAL_KEY）→ 接入指南（REST 连接器/文件导入/LLM 评分员）→ 架构 → 开发 → License）。保留既有 M1-M7 功能文档内容并归位。
- [ ] **Step 3:** CHANGELOG（v1.0.0：M1-M8 汇总）+ CONTRIBUTING（开发流程 + "贡献即同意按项目双许可条款授权"一句）+ version 1.0.0
- [ ] **Step 4:** 提交 — `docs: prepare v1.0.0 release`

---

### Task 9: 走查 + 发布检查单

**Files:** Modify: `docs/backlog.md`；走查证据存 `.superpowers/sdd/2026-11-30-m8-polish-release/walkthrough/`

**走查场景（worktree wrangler dev --local，端口 8788+）：**
1. 绩效页：演示数据下三排行榜数值抽查与 DB 手算一致；CSV 下载内容正确
2. 审计：做一轮动作（提交判定/仲裁/改配置/导出）→ 审计页/端点逐条出现；detail 无敏感值
3. 导出：下载 tar.gz → 本地解包 → 抽查 JSONL 与无明文凭证；labels.csv
4. Cron：直接调 runHourlyRecovery（或 miniflare scheduled）验证回收与恢复计数
5. 发布检查单（写进走查报告）：`pnpm -r test` 全绿、build 绿、迁移重放干净（全新本地 D1 从 0000 重放）、README 快速开始步骤逐一可执行（除真实 CF 账号冒烟——无账号，backlog 已列）

- [ ] **Step 1-3:** 走查 + backlog 更新 + 提交 — `docs: add m8 walkthrough evidence and release checklist`
