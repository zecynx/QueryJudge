# Changelog

本项目的所有重要变更都记录在此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [1.3.0] - 2026-12-02

### Demo 主页 · 导航 · 术语

- 主页信息刷新：流程 5→6 步（新增「抽样建集」）、特性卡 8→10（新增「数据可见性」「查询集抽样」）、部署表述改为「单 Worker 全栈自部署」、demo 重置口径三处统一为 03:17 (UTC)
- 导航重排：「评测轮次」提入工作组（标注台/仲裁台/评测轮次/我的记录/准入考试），数据组重排为 查询集/查询库
- 术语统一：评测轮次 / 黄金题库 / 判分·判定 / 翻案（13 处文案 + 守卫测试），4 处页面副标题（评测轮次/查询库/查询集/黄金题库）
- 修复 README 标注员可见范围描述（查询集实为 PM/admin）

### 查询集与抽样

- 查询集（query set）：项目级可复用 query 集合实体（迁移 0014：`query_sets` / `query_set_members` + `eval_rounds.query_set_id`），成员记录所属层、入样概率与来源；三种抽样——随机、分层（自动分位 / 手工边界，含「无频次」层）、PPS 频次成比例抽样（排除无频次 query），seed 全程可复现；`POST /api/projects/:id/query-sets/preview` 只算不存，create 落库并审计，另有列表 / 详情（成员分页）/ 改名 / 删除（被轮次引用时 409 `set_in_use`）；搜索源建轮可传 `query_set_id` 从集合取 query，护栏覆盖跨项目 404、空集 409 `empty_set`、demo 环境单轮超 2000 query 409 `demo_round_too_large`（文件导入分支忽略该字段）
- Web：查询集五步建集向导（过滤 → 方法 → 层配额预览 → seed → 命名提交，超 2000 条软警告）、集合列表 / 详情页（成员分页、引用计数、被引用禁删提示）与侧边导航入口；轮次创建向导新增「query 集」选择器（默认全库、选项显示成员数与预计 pair 数、超阈值软警告不阻断、demo 超限错误直译）

## [1.2.0] - 2026-12-01

### 修复（2026-12-01 补充）

- 版本对比 / 报表的 NDCG 标签含未转义的 `@`，vue-i18n 解析抛错导致对比结果永不渲染（`NDCG{'@'}{k}` 转义修复，含挂载回归测试）
- Demo 落地页已登录时不再只显示"进入控制台"：双身份入口始终可用，点击即切换角色（无需先退出）
- Demo 种子补齐工作队列：第 3 轮新增待仲裁案件（双盲分歧票）与失效确认队列条目（含跨轮次快照差异），仲裁台与失效队列不再为空
- 移除各页面冗余的"返回项目"按钮（新导航已覆盖），保留 403 页的出口
- 修复 demo 清库的外键顺序：`assignments.golden_task_id` 引用 `golden_tasks`，访客产生金标作答后旧顺序会让 wipe（及每日定时重置）整体失败——assignments 先于 golden_tasks 删除（含回归测试）

### 项目作用域信息架构与 Demo 双账号

- 全局"当前项目"上下文：顶栏项目切换器 + 按用户持久化；项目内页面全部迁入 `/projects/:id/...`（可分享、可刷新），旧 `/tasks`、`/arbitration`、`/rounds/:id` 等路径自动重定向；失效项目 id 提示并回退到有效项目
- 侧边导航重组为 工作 / 数据 / 管理 / 设置 四组：查询集、轮次与标注台、仲裁台平级；项目管理移至"设置"（新建 / 重命名 / 删除），原项目列表页与项目详情页解体
- 标注台 / 仲裁台按当前项目领题（删除"取第一个项目"的单项目假设）；`GET /api/projects` 排序固定，`GET /api/rounds/:id` 新增（成员可读的轮次基础信息）
- Demo 双账号：`demo-rater@queryjudge.dev`（纯标注员，预置第一轮标注历史）与 `demo-admin@queryjudge.dev`（PM+仲裁），落地页双身份入口；写守卫覆盖两个账号

### 数据可见性（阶段2）

- 我的记录：`GET /api/projects/:id/my/assignments` + 标注台平级页面——本人领取/提交历史（状态筛选、分页），金标任务并入但不暴露身份（source 折叠、不回显正误）
- 判定明细：`GET /api/projects/:id/judgments`（PM/admin）+ 绩效页明细区——按人/按轮次过滤全员判定（含 LLM 票，judge 回退显示配置名）
- 查询结果浏览：查询集页选查询后按轮次切换查看判定结果（复用钻取端点，PM/admin；标注员无入口，防判分污染）
- 金标理由持久化（迁移 0013）：`golden_results.reason` 新列，金标提交的理由不再丢弃——我的记录回显后低分金标行与普通低分行不可区分（此前 `grade<2 ∧ reason=null` 可识别探针）；0013 之前的历史金标行无理由留存，仍显示为空

## [1.1.0] - 2026-11-30

### 演示实例与公开主页

- 项目改名 **QueryJudge**（Worker / D1 等资源名同步改为 `queryjudge`）
- 公开主页 `/`：项目介绍、交互式判分迷你演示、一键进入演示；未登录可访问
- 演示实例（`[env.demo]`，`DEMO_MODE=true`）：种子演示数据（3 个轮次覆盖纯人工 / 人机协同 / 进行中）、公开演示账号 `demo@queryjudge.dev`（PM+rater+arbitrator，无 admin）、每日 03:17 (UTC) 自动重置
- `POST /api/demo/reset` 手动重置端点（Bearer token）与 `GET /api/demo/status` 公开状态端点
- 演示写守卫：演示账号的销毁性端点（删项目、改项目配置、删搜索源 / LLM 配置）返回 403 `demo_guarded`
- 设计变量落地（判分刻度色即品牌色）、登录页分栏、判分按钮刻度色、演示横幅
- CI tag 部署改为 `wrangler deploy --env demo`；自部署默认环境无任何演示逻辑

## [1.0.0] - 2026-11-30

首个正式发布。从系统骨架到判定闭环、增量复用、三层质控、指标报表、搜索源接入、LLM 评分员、绩效审计导出的完整里程碑汇总。

### M1 · 系统骨架

- Monorepo（`packages/worker` Hono API + `packages/web` Vue 3 SPA），Cloudflare Workers + D1 + KV 单包全栈部署
- 自建认证：argon2id 密码哈希、KV session（7 天滑动过期）、首个注册用户自动成为租户管理员、此后邀请制
- 租户/项目/成员管理：全业务表 `tenant_id` 行级隔离，角色门禁（tenant_admin / project_manager / rater / arbitrator）
- tag 触发的 CI/CD 部署流水线（测试 → 前端构建 → `wrangler deploy`）

### M2 · 判定闭环

- 查询/结果 CSV、JSONL 导入（规范化文本哈希去重、幂等比对对落库）
- 轮次生命周期（draft → rating → done）与双人盲评原子派发（判分 0–3、低分理由必填）
- 分歧盲仲裁：A/B 匿名随机排序、不能仲裁自己判过的对、理由必填
- 黄金标签版本化：finalizePair 原子落库、version 递增、每 (project, query, product) 至多一条 active 标签
- 标注台 / 仲裁台 / 轮次详情前端

### M3 · 增量复用

- 黄金标签指纹复用：快照指纹一致即自动复用定稿（`reuse_flag=1`），零人力、不产生新标签版本
- 失效确认队列：指纹变质 pair 入队暂存旧判分，批量 rejudge / 豁免处置，队列清空才能启动轮次
- 复用率统计三分类（reused / fresh_judged / invalidated_pending）
- 下架语义：本轮缺席商品不动历史标签、不参与统计

### M4 · 质量控制

- 黄金题库（手动录入 / 从完结比对对收录）与准入考试（合格才能取题，admin/PM 不豁免）
- 任务内混入黄金题 + 熔断（alert / suspend 两档，最近连续全错或窗口正确率过低触发）
- 双人一致率与 Cohen's Kappa QC 面板
- 抽样重评与翻案回流：done 轮次抽样派给未参与者重评，翻案回仲裁写下一版黄金标签

### M5 · 指标报表

- 轮次 NDCG@k / Precision@k / MRR@k 实时计算，overall + by_category + by_query_type 三层聚合
- 版本对比升降榜：固定口径逐 query delta，单侧缺席为 null 不 coerce
- 钻取追溯：指标数字 → query → pair → 判定明细全链路可回溯
- 覆盖率分桶（reused / human_agreed / arbitration + resample 翻案审计行）

### M6 · 搜索源接入

- 通用 REST 连接器 + generic / Elasticsearch / Solr 三套预置模板（请求模板占位符 + 最小 JSONPath 子集响应映射）
- 凭证 AES-256-GCM 加密落库（`CREDENTIAL_KEY`，缺钥 fail-closed），API 响应恒脱敏
- 建轮次经 `search-fetch` 队列自动抓取召回：业务失败行级重试、系统性异常队列重投、搁浅 job 超时救回
- 连接测试端点与抓取进度可见（fetch 块 + 复用三分类）

### M7 · LLM 评分员

- 多 LLM 配置：OpenAI 兼容（base URL 自动拼 `/chat/completions`）与 Workers AI（零配置 `[ai]` 绑定）两 provider，api_key 加密落库
- 判定模式三选：human（双人盲评）/ human_llm（1 人 + 1 机，省一半人力）/ llm_panel（双机一致零人力），分歧仍走匿名仲裁
- 故障语义：annotate/retry 重置重投、annotate/fallback 降级为双人（部分或全部 LLM 故障都有人工完成路径）
- 按模型黄金题校准（选型工作流）与覆盖率五桶、prompt 模板版本留痕

### M8 · 绩效 · 审计 · 导出 · 发布打磨

- 绩效报表：标注员 / 仲裁员 / LLM 评分员三视角绩效指标（完成量、一致率、推翻率、维持率等 11 项）+ CSV 导出，前端排行榜页
- 审计日志：22 个动作埋点全覆盖（判定/仲裁/失效/熔断/配置/轮次/成员/导出/Cron），best-effort 不阻塞业务，查询端点带过滤分页
- 项目全量导出：tar.gz（18 实体 JSONL + manifest，凭证导出密文原文）与权威标签 CSV
- Cron 自愈：每小时回收超 24h 未答 assignment、恢复提交崩溃楔住的 pair
- backlog 分诊修复：仲裁/重评唯一索引、compare 自比 400、collecting 轮询收敛、members 路由守卫、zod 错误包络统一等
- 发布门面：AGPL-3.0 LICENSE、README 重组（快速开始/部署/接入指南）、CONTRIBUTING（含双许可 CLA 声明）
