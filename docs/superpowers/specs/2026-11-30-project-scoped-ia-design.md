# 项目作用域信息架构重构与 Demo 角色化设计

日期：2026-11-30
状态：已获提出者批准方向（角色形态 / 数据可见性 / 两阶段节奏三项关键决策已确认）

## 意图与背景

当前应用建立在"单项目假设"上：标注台 / 仲裁台取 `GET /api/projects` 返回的第一个项目（`stores/rating.ts`、`stores/arbitration.ts` 的 `start()`），且后端项目列表无 `ORDER BY`，顺序未定义。这导致 demo 体验怪异：

- 访客登录后落在"项目列表"（管理员心智的页面），而真正的核心体验（判分台）在另一个导航项里，绑定在看不见的"第一个项目"规则上；
- demo 里"新建项目"是允许的（demoGuard 只拦销毁性操作），访客建一个空项目后，标注台可能 silently 切到空项目显示"暂无任务"，看起来像坏了；
- 标注台 / 仲裁台上没有任何"当前在哪个项目"的提示；
- 已领取 / 已标注的数据完全无处可看；查询与其各轮次结果也没有浏览入口。

提出者确认的六点需求：

1. Demo 应该可以选择角色：标注员还是管理员；
2. 标注台 / 仲裁台需要知道正在对哪个项目进行标注；
3. 应该有地方看分配、标注的数据（现在看不到）；
4. 应该有地方看查询和对应的结果（可切换不同批次 / 版本，即轮次）；
5. 项目做成独立的切换按钮（对标注员）；管理员在设置里创建新项目；
6. 查询集、轮次应与标注台、仲裁台平级；准入考试、搜索源配置、绩效等入口一并重构（当前信息结构混乱）。

## 目标 / 非目标 / 反目标

### 目标

- G1 全局"当前项目"上下文：所有项目内页面作用于当前项目；顶栏项目切换器可随时切换；URL 保持 `/projects/:id/...` 可分享、可刷新。
- G2 新信息架构：侧边导航按 工作 / 数据 / 管理 / 设置 分组，查询集、轮次与标注台、仲裁台平级。
- G3 Demo 双账号：标注员（纯 rater）与管理员（PM + arbitrator），落地页双 CTA 分别进入。
- G4（阶段2）我的记录：标注员查看自己在当前项目的领取与提交历史。
- G5（阶段2）管理员按人下钻全员判定明细。
- G6（阶段2）查询集结果浏览：选定查询后切换轮次查看判定结果。

### 非目标

- 不改 API 的项目隔离语义、评分 / 仲裁 / 质检业务逻辑、角色权限模型（不新增角色）。
- 不做无项目 id 的"干净 URL"；不做跨项目对比报表。
- 不种子第二个演示项目（六点和关键决策均未要求；单项目 + 切换器已足够讲清产品）。
- 不重做视觉风格（沿用 2026-11-30 demo-landing 设计确立的样式体系）。

### 反目标

- demo 演示路径上再出现"看不见的上下文"（用户不知道自己在哪个项目）。
- 标注员在判分前看到他人 / LLM 的判定结果（结果浏览必须只对 PM/admin 开放，防污染）。
- 为 demo 堆花哨种子数据而拖慢每日重置（wipe + reseed 必须保持快速、幂等）。

## 约束

- 技术栈：Cloudflare Workers + Hono + D1（drizzle）；Vue 3 + Element Plus + Pinia + vue-i18n（zh-CN 单语言包，新文案全部进 locale）。
- 演示租户所有种子行使用固定 `demo-` 前缀 id；每日 03:17 UTC 全量 wipe + reseed；`setup_state` 跨重置保留。
- demoGuard 写守卫语义不变：销毁性操作（删项目、改配置等）在 demo 实例上继续被拦截。
- 现有测试基线：web（vitest：stores / router / landing-cta / useDemoStatus）、worker（路由与种子测试）。新行为必须补测试，受影响旧测试同步改写。
- README 的"单项目假设"条目在阶段1交付后删除，演示账号说明同步更新。

## 方案（已与提出者确认的决策）

### 决策 1：Demo 角色 = 两个演示账号（提出者选定）

落地页两个 CTA「以标注员身份体验」「以管理员身份体验」，分别以两组公开凭据走正常登录。

- 否决：三个账号（标注员 / 仲裁员 / 管理员）——访客要在三个身份间来回登录才能看全流程，动线过长；
- 否决：单账号 + 界面内视角切换——视角是假扮的，与真实权限行为（菜单隐藏、403）不一致。

### 决策 2：数据可见性 = 标注员看自己 + 管理员看全员（提出者选定）

标注员新增"我的记录"页；管理员在绩效页基础上按人下钻判定明细。两侧都需要新 API。

### 决策 3：一份设计、两阶段实施（提出者选定）

- 阶段1：当前项目上下文 + 路由 / 导航重构 + Demo 双账号（§A–§D）。交付后 demo 体验正常，README"单项目假设"条目删除。
- 阶段2：数据可见性（§E–§G）。依赖阶段1的路由结构，独立交付。

### 决策 4：Demo 标注员预置部分标注历史（提出者选定）

种子把部分已 finalize pair 的一票从假 rater 改记到演示标注员名下（re-attribution，不产生第三票、不改变 finalize 状态），使"我的记录"首次进入即有数据，管理员绩效页也能看到"演示标注员"——两个演示账号讲同一个故事。改记行的 grade / reason 必须满足一致性（grade < 2 必须有 reason）；对应假 rater 的绩效数字相应减少；种子测试同步更新。具体改记数量与分布留给实现者（建议覆盖一个轮次内的一批 pair，十几条量级）。

### 早期方案取舍记录

提出者六点需求之前的轻量方案（仅改 demo 落地页 + 当前项目标识、不碰 IA）已被六点需求整体取代，不再考虑；种子第二个演示项目随之失去必要（见非目标）。

## 架构与实现设计

### A. 当前项目上下文（阶段1）

新增 Pinia store `stores/currentProject.ts`：

- state：`projects: {id, name}[]`、`currentId: string | null`、`loaded: boolean`；
- `ensureLoaded()`：拉 `GET /api/projects`；若持久化的 currentId 不在列表中（项目被删 / 换租户 / 首次登录），回退到列表第一项；列表为空则 `currentId = null`；
- `setCurrent(id)`：更新 state 并写 `localStorage["qj:currentProject:<userId>"]`（按用户隔离，退出登录不清除、切换账号不串）；
- 后端 `GET /api/projects` 增加 `ORDER BY createdAt, id`，保证"回退到第一项"行为确定。

URL 与 store 的和解规则（URL 优先）：

- 全局路由守卫对所有 `/projects/:id/*` 路由先 `ensureLoaded()`，再校验 `:id`：在用户的项目列表中且 ≠ currentId → adopt（`setCurrent` + 持久化），保证分享链接、刷新、旧路由重定向落地后，切换器、侧边导航、页面三者永远一致；
- `:id` 不在列表中（demo 每日重置清掉的访客项目、失效书签、跨租户 id）→ 重定向到当前有效项目的同一页面（无有效项目则按无项目空态处理），并 toast 提示"项目不存在或已被删除"（文案进 locale），不渲染半残页面、不放任 API 404 成 load_error。

顶栏（AppLayout 头部新增通栏）：品牌区右侧放项目切换器（el-select 或 el-dropdown），显示当前项目名；切换行为 = `setCurrent(id)` + 若当前路由含 `/projects/:id` 则 `router.replace` 到同页新 id，否则跳到新项目的默认页（rater → 标注台，其他 → 轮次）。无项目时切换器隐藏，显示空态引导。

标注台 / 仲裁台改造：

- `rating.ts` / `arbitration.ts` 删除 `projects[0]` 逻辑与"单项目假设"注释；`start(projectId)` 改为接收项目 id 参数；
- RatingPage / ArbitrationPage 从路由参数取 id 调用 `start()`，并 watch 路由 id 变化重新 `start()`（切换项目 = 换一批任务，状态重置）。

### B. 路由与导航重构（阶段1）

项目内页面全部挂到 `/projects/:id/` 下（API 路径不变，仅前端路由迁移）：

| 新前端路由 | 页面 | 来源 |
|---|---|---|
| `/projects/:id/tasks` | 标注台 | 原 `/tasks` |
| `/projects/:id/arbitration` | 仲裁台 | 原 `/arbitration` |
| `/projects/:id/queries` | 查询集 | 原 ProjectDetailPage 查询 tab |
| `/projects/:id/rounds` | 轮次列表 | 原 ProjectDetailPage 轮次 tab |
| `/projects/:id/rounds/:roundId` | 轮次详情 | 原 `/rounds/:id` |
| `/projects/:id/exam` | 准入考试 | 不变 |
| `/projects/:id/golden` | 金标题库 | 不变 |
| `/projects/:id/search-sources` | 搜索源 | 不变 |
| `/projects/:id/llm-configs` | LLM 配置 | 不变 |
| `/projects/:id/performance` | 绩效 | 不变 |
| `/projects/:id/my` | 我的记录（阶段2） | 新增 |
| `/projects/:id/settings` | 项目设置 | 新增 |

旧路由重定向：

- `/projects` → 当前项目默认页（rater → tasks，其他 → rounds；无项目 → 项目管理页或空态）；
- `/projects/:id`（ProjectDetailPage 解体）→ `/projects/:id/rounds`；
- `/tasks`、`/arbitration` → 当前项目对应页；
- `/rounds/:roundId` → 新增 `GET /api/rounds/:id`（返回轮次基本信息含 `project_id`，任何项目成员可读）解析后跳转 `/projects/:id/rounds/:roundId`；解析失败（404 / 无权限）→ 当前项目轮次列表。

侧边导航（AppLayout）重组为四组，显隐沿用现有"菜单隐藏是 UX、API 仍 403 强制"的惯例：

- 工作：标注台（rater）｜仲裁台（arbitrator/PM/admin）｜我的记录（rater，阶段2出现）｜准入考试（rater/PM/admin）
- 数据：查询集（全角色）｜轮次（全角色）
- 管理：绩效（PM/admin）｜金标题库（PM/admin）｜搜索源（PM/admin）｜LLM 配置（PM/admin）
- 设置：项目管理（PM/admin）｜成员（tenant_admin）

项目管理页（设置组，新页面，取代 ProjectsPage）：项目列表 + 新建（沿用 `POST /api/projects`）+ 重命名 / 评分配置编辑（沿用 `PATCH /api/projects/:id`）+ 删除（沿用现有删除端点与 demoGuard）；点击某行 = `setCurrent` 并进入该项目。ProjectsPage 删除，`/projects` 按上表重定向。

项目设置页（`/projects/:id/settings`）：当前项目的重命名与评分配置（PATCH 端点的表单化），与项目管理页共用表单组件。

所有内部链接同步更新：`RoundCreateWizard`、`ProjectDetailPage`（解体后消除）、`ExamPage`、`RoundDetailPage`、`PerformancePage` 的返回按钮等指向 `/tasks`、`/rounds/:id`、`/projects/:id` 的 `router.push` 全部改为新路径。

无项目空态：租户零项目时，项目作用域页面显示空态——PM/admin 引导去项目管理创建；rater / arbitrator 提示联系管理员。

登录后默认落地：rater → 标注台；其他角色 → 轮次列表。LandingPage 的 console CTA 与 LoginPage 的 `homePath()` 默认分支同步改为经 `/projects` 重定向。

### C. Demo 双账号（阶段1）

种子（`seed-base.ts`、`constants.ts`）：

- 移除单账号 `demo@queryjudge.dev`（三角色）；
- 新增 `demo-rater@queryjudge.dev` / `demo2026`：角色 rater，姓名"演示标注员"，预置 raterQualifications qualified（沿用现有种子逻辑）；
- 新增 `demo-admin@queryjudge.dev` / `demo2026`：角色 project_manager + arbitrator，姓名"演示管理员"；
- 假 rater / 假仲裁员种子不变；wipe 按 tenant 作用域天然覆盖新旧账号。
- demoGuard 的演示账号清单从单一 `DEMO_USER_ID` 扩展为两个新账号 id（写守卫的端点清单与行为不变）。

前端（`web/src/demo.ts`）：导出两组凭据常量（`DEMO_RATER_*` / `DEMO_ADMIN_*`）。

LandingPage：demo 实例主 CTA 变为两个按钮——「以标注员身份体验」（登录后落 `/projects` → 标注台）与「以管理员身份体验」（登录后落 `/projects` → 轮次列表）；两个按钮下方保留公开账号密码文案（LoginPage 手动登录仍可用）。`landing-cta.ts` 的 `demo` 分支相应拆分或参数化。

README「在线演示」一节改写：两个账号、各自能做什么（标注员：领题判分、我的记录；管理员：建轮次、配 LLM/搜索源、仲裁、绩效、明细下钻）、写守卫与每日重置说明不变。

### D. 阶段1顺带修正

- `GET /api/projects` 加 `ORDER BY`（见 §A）；
- 新增 `GET /api/rounds/:id`（见 §B 重定向需要）；
- rating / arbitration store 测试改写（原 "resolves the first project" 断言改为"使用传入的 projectId"）；
- README 删除"单项目假设"条目；CHANGELOG 记录。

### E. 我的记录（阶段2）

API：`GET /api/projects/:id/my/assignments?limit=&offset=`（登录即可，仅返回本人数据）。每条：assignment_id、状态（assigned / submitted / expired，以现有状态机为准）、query 文本、product 标题、grade、reason、提交时间、来源。

来源范围：包含 initial / resample / **golden** 三类 assignment——金标探针任务同样出现在历史里但**不标注其 golden 身份**（防 QC 探针泄露，与本设计反污染原则一致），其 grade / reason 取自 `golden_results`（只回显本人提交内容，不展示 correct 正误）；**不含 exam**（考试状态与成绩由准入考试页承载，本页只覆盖标注工作）。golden 行的并入意味着端点需要 judgments 与 golden_results 双源 union，实现时注意分页在 union 之后进行。按分配时间倒序，沿用现有 limit/offset 分页惯例。

页面 `/projects/:id/my`：状态筛选 + 表格 + 行展开看判定详情（query、product、我的 grade / reason、提交时间）。空态引导去标注台领题。

### F. 管理员全员明细（阶段2）

API：`GET /api/projects/:id/judgments?user_id=&round_id=&limit=&offset=`（PM/admin）。每行：rater 姓名、round 名称、query 文本、product 标题、grade、reason、提交时间。

落点：绩效页内新增"判定明细"区块（顶部按人 / 按轮次过滤），不新增导航项，避免导航膨胀。

### G. 查询集结果浏览（阶段2）

查询集页升级：左侧查询列表（沿用现有分页 API，全角色可见）；选中查询后，右侧（或抽屉）显示"按轮次的结果"——轮次切换器（select 或 tabs）+ 该查询在该轮次的判定结果，复用 `GET /api/rounds/:id/queries/:queryId/judgments`。

权限：查询列表全角色可见；结果区仅 PM/admin（反目标：防止标注员判分前看到他人 / LLM 结果造成污染）。rater 选中查询时结果区显示无权限提示或不渲染该区。该查询在某轮次无 pair 时显示空态。

## 我拍板的决策（供提出者核对）

1. URL 保留 `/projects/:id` 前缀（可分享、可刷新），切换器只做导航，不引入无 id 的干净 URL；
2. 标注台 / 仲裁台从全局路径迁入 `/projects/:id/` 下，旧路径全部 301 式重定向；
3. 查询结果浏览仅 PM/admin 可见（防判分污染），查询列表本身全角色可见；
4. 管理员明细并入绩效页区块，不新增导航项；
5. demo 管理员账号 = PM + arbitrator（能演示仲裁台），不含 rater（标注体验由标注员账号承担）；
6. 新账号命名 `demo-rater@` / `demo-admin@`，旧 `demo@` 账号随每日重置自然淘汰；
7. 登录后默认落地按角色分流：rater → 标注台，其他 → 轮次列表；
8. 不种子第二个演示项目；
9. 项目管理页点击行 = 切换当前项目（与切换器同一动作）；
10. URL 是项目上下文的最终裁决：路由守卫 adopt 合法 URL id 为当前项目，失效 id 重定向到有效项目并提示（见 §A 和解规则）；
11. 我的记录包含 golden 任务但不标注其身份、不回显正误；不含 exam（推导自提出者确认的"标注员看自己"与反污染原则，如不同意可否决）；
12. demoGuard 账号清单扩展覆盖两个新演示账号。

## 留给实现者的部分

- 切换器用 el-select 还是 el-dropdown、分组导航的分组标题样式、空态的具体文案与排版（进 zh-CN locale）；
- 我的记录 / 全员明细端点的字段命名细节与索引（沿用现有 snake_case 与分页惯例）；
- `GET /api/rounds/:id` 的响应字段（至少含 `id`、`project_id`、`name`、`status`）；
- 查询集页结果区的具体布局（右侧栏 vs 抽屉）；
- 旧路由重定向的具体实现（路由表 redirect 记录 + 必要的解析组件）。

## 测试策略

阶段1：

- web：`currentProject` store 单测（加载、回退、localStorage 按用户隔离、空列表）；router 重定向测试（`/tasks`、`/rounds/:id` → 新路径）；rating / arbitration store 测试改写为"使用传入 projectId"；landing-cta 双 CTA 分支测试；
- worker：`GET /api/projects` 排序断言；`GET /api/rounds/:id` 成员可读 / 非成员 404；种子测试更新（两账号存在、角色正确、旧 demo@ 不存在）。

阶段2：

- worker：`my/assignments` 只返回本人数据、分页正确；`judgments` 明细端点角色门（rater 403）与过滤参数；
- web：我的记录页状态筛选与空态；查询集页结果区按角色显隐。
