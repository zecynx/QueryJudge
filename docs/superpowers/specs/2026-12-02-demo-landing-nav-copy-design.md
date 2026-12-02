# Demo 主页信息刷新 + 导航功能分区优化 + 全站文案统一 · 设计

- 日期：2026-12-02
- 状态：待评审
- 范围：`packages/web`（locales / nav / 页面副标题 / LandingPage）+ README 一行；**不动 worker、不动 API、不动权限**

## 背景与意图

项目经过 1.2.0（项目作用域信息架构、demo 双账号、数据可见性）与未发布的查询集抽样（随机/分层/PPS、五步向导、建轮取集）后，门面与骨架都没有跟上：

1. **Demo 主页（`/` 落地页）内容停在 M8 口径**：5 步流程与 8 张特性卡没有「查询集抽样」——而这恰是最新主打；demo 种子里已备好查询集与 mock 搜索源，访客进 demo 能看到、主页却只字未提，前后断档。「五条命令自部署」与实际命令数（约 9 条）不符。
2. **导航分区与使用频次错位**：「数据」组顺序为 查询库/查询集/轮次（工作流顺序），但 PM 的日常动线是 轮次→仲裁→绩效，轮次是主战场却排在末位；「轮次」二字对 demo 新访客也不够自明。
3. **文案术语不一致**：导航「金标题库」vs 页面标题「黄金题库」；判分/判定/评分/评审四词混用；「推翻率」与「翻案率」并存；demo 重置说明三处措辞不一；README 声称标注员可「查看查询集」但路由实为 403。

目标读者：demo 访客（搜索/推荐团队的 PM 与工程师，决定要不要试用/自部署）与 demo 内两种身份的试用者。

## 目标 / 非目标 / 反目标

**目标**

1. 主页信息覆盖最新能力：查询集抽样进流程与特性卡，数据可见性进特性卡；全部表述与 demo 实际数据、实际命令数一致。
2. 导航按角色动线与使用频次重排：「评测轮次」入工作组，数据组为 查询集/查询库。
3. 术语统一为：**评测轮次 / 黄金题库 / 判分·判定 / 翻案**，并配 4 处页面副标题消歧。

**非目标**

- 视觉/样式重设计：沿用现有设计系统（`--paper`/`--ink`/判分刻度色、Element Plus、`.page-header` 模式）。
- 路由结构、API、角色权限变更（查询集对标注员 403 保持不变）。
- HeroJudge 交互演示、指标示例区（数字与 demo 第 2 轮口径一致，保留）。
- 英文 locale（项目仅 zh-CN）。

**反目标（做了就算失败）**

- 为追新推翻 1.1.0 落地页的结构与视觉。
- 术语改名扩散到 API 字段、英文标识、CHANGELOG 历史。
- 借文案统一之名改写与本次无关的页面文案。

## 约束

- 只改 `packages/web` 与 README 第 13 行；`pnpm -r test` 与 `pnpm --filter web build` 必须全绿。
- 文案改动只改 i18n value、不改 key（避免连锁修改）；唯二新增 key 是 4 个页面副标题。
- 术语在正文语境保留简写（见术语规则的「全称/简写分工」），不做全文机械替换。

## 方案对比与选择

### 导航分区（用户已选定 B）

| 选项 | 内容 | 取舍 |
| --- | --- | --- |
| A 保守 | 仅「数据」组内重排为 轮次/查询集/查询库 | 改动最小，但轮次的归属问题留着 |
| **B 中度（选定）** | 轮次提入工作组；数据组＝查询集/查询库 | PM 打开侧边栏第一眼就是主战场；「评测轮次」的命名让归属顺理成章 |
| C 不动 | 只做主页+文案 | 放弃频次排序诉求 |

### 主页（选定方案一）

| 方案 | 内容 | 取舍 |
| --- | --- | --- |
| **一 · 内容刷新（选定）** | 结构不动；流程 5→6 步、特性 8→10 张、文案按事实修订 | 页面 1.1.0 才建，结构没坏，缺的是内容新鲜度 |
| 二 · 叙事重构 | 围绕双身份 demo 重排故事线 | 超出「介绍信息优化」范畴，推翻刚建的页面 |
| 三 · 最小补丁 | 只加查询集一张卡 | 漏掉文案统一需求 |

### 术语（逐个与用户确认）

- **评测轮次**（用户提议，选定）：全称用于导航/列表页标题/新建按钮/向导标题；正文保留简写「轮次/第 N 轮」。优于裸「轮次」（不自明）与「评测」（与类目词「测评」近义撞车、丢失计数叙事）。
- **黄金题库**（保留）：导航「金标题库」改齐。「黄金题」是标注质检行业标准词；它与「黄金标签」（版本化真值）的区分靠副标题而非改名。
- **判分/判定**（保留分工）：判分＝动作与分数，判定＝记录与模式；「评分」仅保留于角色名「LLM 评分员」；淘汰「评审」。
- **翻案**（统一）：绩效页两处「推翻」改「翻案」，与钻取/QC 既有用法看齐（3 处翻案 vs 2 处推翻，统一到翻案改动最小且生动；「改判」更正式但 churn 更大）。

## 详细设计

### 1. 导航（`utils/nav.ts` + `utils/nav.test.ts` + locales `layout` 段）

新结构（角色可见性规则不变，仅改归属与顺序）：

```
工作    标注台(rater) → 仲裁台(arbitrator/PM/admin) → 评测轮次(全员) → 我的记录(rater) → 准入考试(rater/PM/admin)
数据    查询集(PM/admin) → 查询库(全员)
管理    绩效 → 黄金题库 → 搜索源 → LLM 配置（不变；「金标题库」标签改「黄金题库」）
设置    项目管理 → 成员（不变）
```

- `buildNavSections`：rounds 项从 data 移到 work（位于 arbitration 之后、myRecords 之前）；data 组内 querySets 提到 queries 之前。
- `layout.navRounds` value：「轮次」→「评测轮次」；`layout.navGolden` value：「金标题库」→「黄金题库」。
- 测试更新（`nav.test.ts`）：
  - rater flat keys：`["rating","rounds","myRecords","exam","queries"]`，sections `["work","data"]`；
  - PM+arbitrator flat keys：`["arbitration","rounds","exam","querySets","queries","performance","golden","searchSources","llm","projectManage"]`；
  - data 组断言改为 `["querySets","queries"]`；work 组含 rounds；修正 rater 用例标题（现标题误写「查询集」）。

### 2. 主页（`LandingPage.vue` + locales `page.landing` 段）

- **heroSub**：改为「QueryJudge 把查询集抽样、双盲双评、专家仲裁、黄金题质控与 LLM 评分员产品化，让高质量离线搜索测评成为日常。」（五个能力按流程顺序）
- **流程 5→6 步**，第 2 位插入「抽样建集」：
  1. 导入查询（不变）
  2. **抽样建集**：随机 / 分层 / PPS 从查询库抽样，seed 可复现，集合跨轮复用。
  3. 抓取召回（不变）4. 双人盲评（不变）5. 分歧仲裁（不变）6. 指标报表（不变）
  - CSS：`.flow` 网格 `repeat(5,1fr)` → `repeat(3,1fr)`（桌面 3×2）；≤900px 维持 2 列。
- **特性 8→10 张**，最终顺序：双盲双评 / 盲仲裁 / 增量复用 / 三层质控 / 指标报表 / **数据可见性** / 搜索源接入 / **查询集抽样** / LLM 评分员 / 绩效·审计·导出。
  - 数据可见性：标注员有我的记录；管理员按人 / 按轮次下钻判定明细，查询结果按轮次浏览。
  - 查询集抽样：随机 / 分层 / PPS 三种抽样，seed 可复现；评测轮次直接从集合取查询。
  - 现有 2 列网格与 `:nth-child(-n+2)` 边线规则对 10 张卡天然成立，无需改 CSS。
- **deployTitle**：「Cloudflare 原生，五条命令自部署」→「Cloudflare 原生，单 Worker 全栈自部署」（实际部署约 9 条命令，诚实表述；deployNote 不变）。
- **heroDemoNote**：尾部「数据每日重置」→「数据每日 03:17 (UTC) 重置」，与 demo 横幅、页脚口径统一（后两处已一致，不动）。
- HeroJudge、NDCG 示例、覆盖率五桶、页脚：不变。

### 3. 术语统一（`zh-CN.ts` value 改动，共 12 处）

| key | 现值 | 改为 |
| --- | --- | --- |
| `layout.navRounds` | 轮次 | 评测轮次 |
| `layout.navGolden` | 金标题库 | 黄金题库 |
| `page.myRecords.colGrade` | 我的评分 | 我的判分 |
| `page.projectDetail.roundWizard.judging.modeLlmPanel` | 双 LLM 评审团 | 双 LLM 判分 |
| `page.projectDetail.roundWizard.judging.configALabel` | 评审 A | LLM 配置 A |
| `page.projectDetail.roundWizard.judging.configBLabel` | 评审 B | LLM 配置 B |
| `page.roundDetail.invalidations.rejudge` | 重新评审 | 重新判分 |
| `page.roundDetail.invalidations.reasonDialogHint` | …不再重新评审。 | …不再重新判分。 |
| `page.performance.raters.colOverturned` | 被仲裁推翻率 | 被仲裁翻案率 |
| `page.performance.llmJudges.colOverturned` | 被推翻率 | 被翻案率 |
| `page.rounds.title` | 轮次 | 评测轮次 |
| `page.projectDetail.rounds.create` / `roundWizard.title` | 新建轮次 | 新建评测轮次 |

后 4 处「评审」是 builder check 抓出的漏网：`configALabel/BLabel` 与被改名的 `modeLlmPanel` 同处一个向导表单，不改会自相矛盾（改后对齐单配置模式的 `configLabel`「LLM 配置」）；`rejudge` 的处置语义就是把比对对放回 pending 重新判分。已 grep 穷尽：`评审` 全项目仅此 5 处（含 modeLlmPanel），`打分` 零出现，`评分` 除「LLM 评分员」外仅 `colGrade` 一处。

不改的：轮次状态（评定中/仲裁中）、轮次详情标题、版本对比、正文中的「本轮/第 N 轮/跨轮」——均为规则允许的简写语境。「LLM 评分员」作为角色/特性名保留。

### 4. 页面副标题（4 个新 i18n key + 4 处模板）

各页 `.page-header` 的 `h1.page-title` 下加一行副标题（样式沿用现有页面次级文本，如 13px / `--ink-soft`；具体呈现留给实施者）：

| 页面 | 新 key | 文案 |
| --- | --- | --- |
| 评测轮次列表 | `page.rounds.subtitle` | 每一轮＝一次完整的判分与指标计算，可跨轮对比 |
| 查询库 | `page.queries.subtitle` | 项目内全部查询，支持 CSV / JSONL 导入与自动去重 |
| 查询集 | `page.querySets.subtitle` | 从查询库抽样的可复用查询子集，供评测轮次直接取用 |
| 黄金题库 | `page.goldenBank.subtitle` | 人工维护的标准答案题，用于准入考试、任务内混入与 LLM 校准 |

注意：QuerySetsPage 有两个 `.page-header`（列表视图 ~L233 与详情视图 ~L277），副标题只加列表视图。

### 5. README（第 13 行）

「查看查询集与轮次」→「查看查询库与评测轮次」（标注员对查询集实为 403，保持门禁、修正文档）。

## 测试与验证

- `nav.test.ts` 按第 1 节更新；已 grep 确认其余测试文件不引用任何被改字符串。
- `pnpm -r test`、`pnpm --filter web build` 全绿。
- 手动走查：demo 双身份登录看导航分组与顺序；主页 6 步流程网格、10 张特性卡、hero 副标题与注脚；4 个副标题页面。

## 留给实施者

- 副标题的具体样式（沿用各页标题区现有次级文本风格）。
- 流程网格在 ≤900px 的列数细节（维持 2 列即可）。
- 文案标点的最后润色（保持本文件给出的措辞为准，润色不改术语）。

## 附：最终术语表

| 术语 | 含义 | 用法规则 |
| --- | --- | --- |
| 评测轮次 | 一次完整的判分与指标计算活动（可跨轮对比） | 全称用于导航/列表标题/按钮/向导；正文简写「轮次/第 N 轮」 |
| 黄金题库 / 黄金题 | 人工维护的标准答案题（考试、混入、校准用） | 与「黄金标签」（版本化真值）区分，靠副标题说明 |
| 判分 / 判定 | 判分＝动作与分数；判定＝判分记录与模式 | 「评分」仅出现于「LLM 评分员」；不用「评审」「打分」 |
| 翻案 | 原判被重评/仲裁改变 | 统一用「翻案」，不用「推翻」「改判」 |
| 测评 | 类目/领域词 | 仅营销文案（README、hero），不作对象名 |
