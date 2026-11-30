# 打磨清单（各里程碑评审 deferred Minors）

供 M8（绩效 + 打磨）及后续里程碑分诊。每条标注来源里程碑与处理建议。评审已确认均不阻塞对应里程碑的合并。

## 正确性/健壮性候选（建议优先）

- [x] **[M2→M4 已部分收口]** 取题权限曾"任何登录用户可取题"——M4 已收紧为"qualified rater"。残留：assignment 无过期回收（领而不答的 pair 永远卡住），需 M4+ 增加 assignment 过期重派（Cron）——**已修复（M8 T5）**：每小时 Cron 把领取超 24h（`ASSIGNMENT_TTL_HOURS`）未答的 assignment 置 `expired` 并释放派发名额（pair 可被其他评分员领取；原评分员凭 (pair_id,user_id) 唯一行不会被重复派发），走查 s4 已实证回收→再派发闭环。
- [x] **[M2]** 判分提交 insert 与决议之间崩溃会楔住 pair（assignment submitted 但无 judgment）——**已修复（M8 T5）**：每小时 recovery cron 把楔住超 5 分钟（`WEDGE_GRACE_MINUTES`）的 assignment 置回 assigned，评分员凭在途任务重答即补写 judgment（语义见 recovery.ts 注释）。
- [ ] **[M3]** 失效队列 GET 已分块，但跨 chunk 部分失败只报 500（可安全重试，幂等）——可加部分失败报告。
- [x] **[M2]** 并发定稿同键撞部分唯一索引报裸 D1 500——**已修复（M7 claim 守卫隐式修复，M8 T6 测试钉死）**：finalizePair 的原子 claim 使并发定稿恰一个赢家写金标、输家幂等返回 alreadyFinalized；两个并发同意提交同 pair 不再 500、恰一个金标版本（judgments.test.ts 并发用例钉死）。
- [x] **[M3 评审建议]** `arbitrations.pair_id` 加唯一索引（并发仲裁幂等兜底）——**已修复（M8 T6，迁移 0011）**：加 `active` 列 + partial unique 索引 `arbitrations_pair_id_active_unique`（active=1 唯一）。读码确认一对可经 resample 翻案再仲裁（多行合法），故用 partial 而非全表唯一：翻案把旧 active 行置 0 关闭 episode，再仲裁写新 active 行；并发仲裁撞索引转幂等 409，败者 batch 原子回滚不留孤儿 ruling/judgment。
- [ ] **[M1]** 注册三写可用 db.batch 进一步原子化（已有 bootstrap 哨兵兜底，仅孤儿行清理问题）。
- [ ] **[M2]** `admin 可 disable 自己` 已由末位 admin 原子保护收口（M1 修复波）；遗留：无"项目级 rater"细粒度授权（requireRole 只认租户级）——多项目时代需要。
- [ ] **[M1]** invite 的 projectId 当时未校验归属（M1 修复波已修）；memberships 的 project 级角色目前无实际授权语义。
- [ ] **[M3]** 指纹配置含 attrs 时键序敏感（`{"a":1,"b":2}` ≠ `{"b":2,"a":1}`）——深度规范化是增强项。
- [ ] **[M2]** 前端 `price` 类型标 `number|null` 而后端发 string——类型对齐。
- [ ] **[M3]** 失效队列 UI 的 attrs 字段对比未展示（配置 attrs 为指纹字段时 PM 看不到变化内容）。
- [x] **[M4]** 重评恢复路径的并发重试可产生重复 resample_records（存在性检查在 batch 外、无唯一约束；顺序重试安全）——**已修复（M8 T6，迁移 0012）**：`(pair_id)` 唯一索引与"一对可多次重评（每次新 assignment 新 record）"语义冲突（metrics 测试一对多 record 钉死），改用 `judgments(assignment_id) WHERE source='resample'` 部分唯一索引——并发重试败者 batch 原子回滚（judgment 与 record 一起），转幂等 409；M5 读取端取最新去重（drill/performance）仍为兜底。
- [ ] **[M4]** 黄金题 rank 恒为 1 + 无快照题商品全 null 的值特征可被统计识别（盲态弱信号）——禁止无快照题入库/混入，或 rank 从项目分布取样。
- [ ] **[M4]** 迁移 0006 后存量 golden_results（round_id 为 null）不计入任何轮次 QC——无回填，历史计数重置（最终评审确认的取舍）。
- [ ] **[M4]** resampleRatio=0 仍抽 1 对（"至少 1 对"字面语义使 0 不能表示关闭）；任务最少计数为全局口径（非项目内）。
- [ ] **[M4]** 并发 exam/start 可重复出题（占位行/唯一约束可堵）；exam submit 三步写入可合 batch；崩溃致"幻影错题"（补考可恢复，不锁死）。
- [x] **[M5]** 翻案/失效处置后轮次报表与对比面板不自动刷新（QcPanel/InvalidationQueue 的 emit 只刷新 progress）——**已修复（M8 T7）**：两事件统一走 onRoundDataChanged，progress 重载同时递增 panelsNonce；RoundReport/RoundCompare 监听 refreshNonce 重取（compare 未选对比轮时为空操作）。
- [x] **[M5]** metrics partial 提示"尚未完成"措辞对 done 但含失效 pair 的轮次不准确——**已修复（M8 T6）**：前端语言包改中性措辞"按已定稿 X/Y 对计算"。
- [ ] **[M5]** 单轮项目无 UI 钻取入口（RoundCompare 排除当前轮、RoundReport 只有类目级表）——需 metrics 响应加 per_query 数组 + 报表 query 级表格（兑现 plan T6 原始设想）。
- [ ] **[M5]** drill 端点为单 query 解析整轮 grades（千级内无碍，规模增长后给 resolveRoundGrades 加可选 queryId 过滤）。
- [x] **[M5]** compare 允许 a==b 自比（退化为全 0 delta，UI 已排除当前轮，可选加 400）——**已修复（M8 T6）**：compare 端点对 a==b 返回 400 `invalid_params`。
- [x] **[M6]** finalize 经全部队列重投仍失败且 job 已 resolved 的残局：轮次卡 collecting 零 pending/failed，retry 端点救不回——**已修复（M8 T6）**：fetch/retry 端点对 collecting 且无 retryable job 的轮次补触发 `finalizeRoundIfComplete`（从 fetch-consumer 导出），轮次解脱 collecting 回 draft。
- [ ] **[M6]** 消费者每条消息全量扫轮次快照/pair 做内存去重（O(N²) 读放大）——规模增长后按 product_id 集合定向查询。
- [ ] **[M6]** 消费者错误分类是按位置而非类型（fetch/persist 块内的瞬时 D1 错误记为 job failed 而非队列重投）——可见可人工恢复，如需更细可重构为类型分类。
- [ ] **[M6]** 前端：编辑源时认证值占位为空框+提示而非字面 `••••`。
- [x] **[M6]** collecting 轮询在持续错误态不收敛——**已修复（M8 T7）**：连续失败 3 次 stopPolling，错误条带提示"已暂停自动刷新"并保留手动重试按钮；任一次加载成功即重置计数并恢复轮询。
- [ ] **[M6]** fetch_jobs 无 (round_id, status) 索引（当前唯一索引前缀覆盖，数百级 job 无碍）。
- [ ] **[M7]** retry 的 attempts 0→0 ABA：重置前在途旧消息的陈旧失败簿记可覆盖新代 pending job（M6 fetch 同构）——后果可经再一次 retry 救回；修法：消息携带代次令牌（job.updated_at CAS）或 generation 列。
- [ ] **[M7]** 在途消费者与 fallback 竞态的残余形态已由 job-pending 写票守卫封闭；如需彻底封死可评估 pair 级决策票记录（deciding judgment IDs on pair，终审建议 3）。
- [ ] **[M7]** 校准 item 不存实际使用的 snapshot_id（latest 快照漂移后不可复算/审计；跨 run 基准可能漂移）——item 加 snapshot_id 并在明细读取同一快照。
- [ ] **[M4]** PM membership 不限 projectId 的解释偏宽（被资格门兜住，不泄题）；同用户并发可取重复黄金题（30 天窗口基于结果而非在途）。
- [x] **[M6]** fetch/retry（及建轮次）"先重置/建行、再投队列消息"两步之间崩溃 → pending job 无消息可消费、轮次搁浅在 collecting——**已修复（M6 终审）**：消费者对系统性异常走 `message.retry()` 队列重投；retry 端点把 updated_at 超龄 10 分钟的 pending job 视为搁浅并连同 failed 一起重置重投。
- [ ] **[M6]** 凭证密钥轮换无过渡（旧密文随换钥不可解密，test 报 credential_error）——如需轮换，加密钥版本（enc:v2 双密钥窗）或提供批量重录工具。

## 性能/规模

- [ ] **[M1]** Element Plus 全量引入 → 1.1MB chunk，改按需引入（unplugin-vue-components）。
- [ ] **[M1]** vitest 旧包名 `@cloudflare/vitest-pool-workers` 弃用警告 → 迁移 `@cloudflare/vitest-plugin`。
- [ ] **[M2]** 商品指纹 WebCrypto 逐行 await 已并行化（修复波）；任务取题/导入在大数据量下的进一步批量化留待真实负载验证。

## 前端 UX 打磨

- [ ] **[M1]** 表单 `validate()` 未捕获 rejection 控制台警告（多页面）；Setup 页一帧闪烁；redirect 校验未排除 `//host`；登录页 needsSetup 无缓存；并发 fetchMe 重复请求。
- [x] **[M1]** zod 校验失败响应体形同 `{success:false}` 与全局 `{error}` 风格不一致——**已修复（M8 T7）**：新增 worker `src/validation.ts` 包装 zValidator 注入共享 hook，统一输出 `{ error: "invalid_params", issues }`（llm-config test 端点的私有 hook 同步移除）；已核对前端仅按字符串 `body.error` 取码，无旧格式依赖。
- [ ] **[M2]** 提交成功但取下一题失败时误报"提交失败"（实际已提交，重试 409 自愈）；重复进入 /tasks 重复领题（依赖 assignment 回收）；`—`/`¥` 硬编码符号；轮次向导 @closed 无条件刷新；死三元 `:type="started?'success':'success'"`；loadError 死 key。
- [x] **[M2]** gradeHint 硬编码 0-3——**已修复（M8 T7）**：提示文案改为 `0-{max}` 并取判分 surfaces 已有的 levels 数据流（rating task / arbitration case，无 levels 回落 4 级），数字键监听扩到 0-9 且按 levels 截断，宽量表键盘可达。
- [x] **[M2]** rater 直接访问 /members 显示空页面而非无权限提示——**已修复（M8 T7）**：路由 meta.roles + 全局守卫，缺角色重定向到新 /403 提示页（API 403 兜底不变）。
- [ ] **[M3]** 失效队列：豁免弹窗内操作失败的错误提示被遮罩遮挡；load() 不清上次错误；409 路径未显式 clearSelection。
- [ ] **[M4]** golden 题库页无前端角色守卫（后端 403 兜底）；reason_required 错误提示残留至下次提交；考试 already_submitted 路径进度计数显示漂移；QC 面板加载失败不区分错误类型。
- [ ] **[M2]** 重置密码无二次确认；initialPassword 对话框关闭后仍驻留组件状态（应清空）。
- [ ] **[M1/M2]** 测试基建：部分测试夹具失败时可能泄漏共享 D1 行（fixture 泄漏）；部分测试名与行为名实不符（如 headerless concurrent 命名）。

## 测试精度

- [ ] **[M1]** 唯一约束测试断言精确到消息（`.rejects.toThrow('UNIQUE constraint failed')`）。
- [ ] **[M4 注意]** shuffle 测试概率性（P(flake)≈2e-6）——可改注入式 RNG。

## M7（LLM 评分员）

已知限制（与 README M7 节同步）：

- [ ] **[M7]** LLM 入队只挂三个钩子时点（import-results / 抓取收尾 / rejudge）：钩子后创建/启用的配置不给存量 pending pair 补票——如需轮次级"补投 LLM"入口，后续版本评估。
- [x] **[M7]** 校准基础设施失败导致 run 永 running——**已修复（M7 终审）**：run retry 端点重置 failed 与超龄 pending items 并重投，item 终态后 run 正常 done。
- [ ] **[M7]** Workers AI 本地 dev 限制：AI 绑定 remote 模式需 `CLOUDFLARE_API_TOKEN`；`wrangler dev --local` 下 `env.AI` 不可用，workers_ai 配置本地以 `not_configured` 失败——本地验证走 openai_compatible。
- [ ] **[M7]** LLM 票暂无 Kappa / 一致率：QC 双人一致率只算双人 initial；人机 / 双机一致率留待后续。
- [ ] **[M7]** human_llm 轮 pair 仅 1 人工名额：误领不答即楔住该 pair 人工票（M2 assignment 无过期问题在 hvr=1 下更尖锐；fallback 不回收已领取未提交的人工作业）——**M8 T5 已部分缓解**：Cron 24h 过期回收把楔住窗口收敛为 24h（README 已知限制同步）；残留：fallback 仍不回收在途人工作业、24h 窗口内 pair 仍不可派发。

各任务审阅 deferred Minors（终评分诊）：

- [ ] **[M7]** `extractJsonObject` 取 first-`{`→last-`}` 与注释"第一个对象"字面偏差：方向 fail-closed 不写脏票，注释已钉语义（T1 Ruling: park）。
- [ ] **[M7]** judgments 新列依赖 drizzle positional NULL-padding（schema 序）：下次触 judgments 列时改显式列名（T1）。
- [ ] **[M7]** T1③：唯一约束测试断言可再收紧到具体表/字段与 `/UNIQUE/`，避免只证明"发生了任意拒绝"。
- [ ] **[M7]** llm_configs PATCH 无法清除已存 api_key（单向门，符合 spec 字面）；zod 400 与 test 端点 `invalid_params` 格式不一致（同 search-sources 既有）（T2）。
- [ ] **[M7]** llm_panel 纯 LLM 票的仲裁 `overruled_assignment_ids` 恒为 `[]`（LLM 票无 assignment）；仲裁 UI 的模型直出列留待 M8，数据层可先经 `llm_config_id` 回溯。
- [x] **[M7]** 迟到第三票会在仲裁选票中多出一条匿名 ballot——**已修复（M7 终审）**：仲裁选票按 createdAt/id 取前两条。
- [ ] **[M7]** 未知 queue 名分发已显式二分 + ack-and-log（T5 落地），但无直接测试（T5 deferred）。
- [ ] **[M7]** rejudge 触发的 LLM 入队非原子（best-effort 语义与全仓一致，记录）（T4）。
- [ ] **[M7]** annotate/retry 逐行 UPDATE 未分块（同 M6 镜像；job 数 = pair×config，整轮故障时为数千次串行写，可再优化）（T7）。
- [x] **[M7]** 在途消费者与 fallback/retry 竞态——**已修复（M7 终审）**：写票与簿记校验同代 pending job，fallback 按 pair 原子降级并删除 jobs。
- [ ] **[M7]** `calibration_running` check-then-insert TOCTOU（良性：并发双跑仅多跑一轮校准，PM 触发场景）（T8）。
- [ ] **[M7]** 校准/入队的分块循环在现有规模未真触发多 chunk（>10 行 insert、>100 消息 sendBatch 路径只有算术保证，无实测）（T8）。
- [ ] **[M7]** human-first e2e 依赖 miniflare ~1s 队列 flush 时序（测试基建，T5）。
- [ ] **[M7]** 测试精度：coverage fixture 时间戳可再显式化、五桶 sort 注释可补（T6，测试代码修饰）。
- [ ] **[M7]** 前端：配置创建后名称框未锁定、判定步加载失败无重试按钮、`configRequired` 文案复用（T9）。

## M8（绩效 · 审计 · 导出 · 自愈）

各任务审阅 parked Minors（v1.0.0 走查后汇总，均不阻塞发布）：

- [ ] **[M8 T1]** resample 提交不写审计 action（刻意取舍：翻案可观测性由轮次状态回退 + 仲裁队列 + 钻取 resample 块覆盖；如需独立 `resample.submit` 审计行后续再议）。
- [ ] **[M8 T1]** `llm_config.update` 审计断言较弱（只钉 action 存在，未逐字段核对 detail）。
- [ ] **[M8 T1]** 租户级动作（member.invite / member.reset_password）`project_id=null`，不可经项目级 audit-logs 端点检索（规格继承缺口——走查 s2 实证：行落库正确、detail 无初始密码，仅缺租户级检索入口）。
- [ ] **[M8 T1]** 审计读侧 `JSON.parse(detail)` 无容错：单行坏 JSON 会使整页 500（写侧 best-effort 不会产生坏行，理论级）。
- [ ] **[M8 T2]** performance 的 resample round-match 守卫无直接测试（守卫与钻取端点同规则，间接覆盖）。
- [ ] **[M8 T2]** rater/LLM 去重取最新、LLM final 解析取最早的不对称（均有注释钉语义；统一化留待终评分诊）。
- [ ] **[M8 T4]** 导出审计计数测试与用例顺序耦合（共享夹具计数）；tar 条目名长度按字符而非字节截断（非 ASCII 名理论上可超 USTAR 100 字节）；`ownsProject` 每请求双建 db 连接；labels.csv 的 queries join 未加 projectId 过滤（gold_labels 已限定项目，理论性）。
- [ ] **[M8 T5]** unwedge UPDATE 未复查 notExists（SELECT→UPDATE 间落入 judgment 的理论窗口；batch 语义下无害）；recovery 的 inArray 未分块（单项目规模无虞）；initial 恢复不重派本人的语义已文档化于 recovery.ts（081ac34），README 未展开。
- [ ] **[M8 T7]** collecting 轮询停止/refreshNonce 联动无回归测试；走查报告调用点计数笔误（文档级）；levels>10 时数字键 0-9 不够用（键盘提示按 levels 截断，>10 级量表键盘不可达，鼠标可用）。
- [ ] **[M8 T8]** README 未标注 llm test 端点 PM/admin 专属（省略非不实）。

## 发布前必做（欠账）

- [ ] **真实 Cloudflare 部署冒烟**：SPA deep link、生产 KV 节流续期行为、D1 迁移 --remote、wrangler secret 配置全流程。
- [ ] CI 增加 `tsc --noEmit` 与迁移重放检查（最终评审建议 4）。
