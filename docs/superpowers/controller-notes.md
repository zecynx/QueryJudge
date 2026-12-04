# Controller Notes（跨会话持久化的执行经验）

本文件记录 SDD 控制器在本仓库执行里程碑时积累的 harness 操作经验。compact 后先读本文件。

## 模型档位（每次 subagent 派发必须显式指定 model 参数）

- **2026-12-04 起（用户指令，第四版——Kimi 配额只花在杠杆点，详见 docs/superpowers/model-strategy.md）**：
  - **SPEC / PLAN / 设计裁决** → `kimi-code-plan-cn/k3.1-pro#high`（用户切会话模型，或派 k3.1 子代理起草、控制器终审定稿）。
  - **高风险终审**（并发/迁移/资损/认证相关的整支评审）→ `kimi-code-plan-cn/k3.1-pro#high`。
  - **其余全部** → `opencode-go/deepseek-v4.1-flash`：
    - 实现（含级联线，禁止再用 highspeed/k3.1-pro 实现）
    - 任务级评审、修复、复审、修复波、终审修复波
    - 低风险整支终审（CRUD/UI 为主、无并发/迁移/资损面的里程碑）
  - **编排控制器会话本身** → 用户应以 `opencode-go/deepseek-v4.1-flash` 启动/切换执行会话（项目 opencode.json 已设默认为 DeepSeek）；只有计划与高风险终审时切 Kimi。
- **同模型闭环对策**：DeepSeek 实现由 DeepSeek 评审时，高风险里程碑的整支终审必须用 k3.1-pro 兜底（v1.0 数据：修复引入新缺陷占未闭环原因的 3/6，跨模型终审是安全网）。
- 变体名 low/high/max 经 models 工具核实。
- **教训：M5/M6 连续十余次派发遗漏 model 参数全部继承会话模型（k3）；M9a/M9b 评审误用 k3.1-pro（应 DeepSeek）——写派发时把 model 字段放在参数列表第一位，且派发前对照本节。**

## Harness 缺陷与对策

- **原生 worktree_create 不可用**：用 `git worktree add .worktrees/<name> -b <branch>`。
- **subagent 无法 resume**（传 sessionID 会被截断成 "ses" 报错）：修复循环一律派**新**子代理，携带 brief 路径 + report 路径 + findings 原文；report 文件是持久记忆。
- **dev server 清理**：进程命令行是 `node .../wrangler.js dev`——`pkill -f "wrangler dev"` 匹配不到，必须用 `pkill -9 -f "wrangler.js dev"` + `pkill -9 -f "workerd"`；只杀 workerd 子进程会留 wrangler 父进程反复重生（M5 合并时踩过：两实例互抢 D1 文件锁 SQLITE_BUSY 崩溃循环）。
- **端口**：主仓 dev server 固定 8787；worktree 走查用 8788/8789（先 `lsof -ti:<port>` 检查）；wrangler 端口被占自动递增。
- **会话移动**：worktree 就绪后用 execute 调 `tools.opencode.session_move` 切工作目录。
- **浏览器工具**：tabs 共享 cookie（多角色走查需串行切换登录）；`tabs.focusedTabId` 可能为空，须用显式 tabID；`browser.evaluate` 脚本需 IIFE 包裹防标识符冲突；code-mode 无 setTimeout，等待用 `browser.wait` 或页面内 promise。

## 测试与环境

- **基线验证**：worktree 创建后 `pnpm install && pnpm -r test`，全绿才开始派发。
- **miniflare 行为**：测试池会**自动派发队列消息到消费者**（M6 发现）——涉及 collecting 轮次的测试要么用真队列 + waitFor 轮询同步，要么"建行不发消息"保持确定性。
- **迁移**：worktree 内首次跑测试前需 `wrangler d1 migrations apply DB --local`（wrangler 4 dev 不自动应用）；迁移对既有库的增量安全是审阅重点（M4 曾有 drizzle-kit 产出需手工修正的先例）。
- **D1 变量上限**：每查询 100 绑定变量——inArray 必须分块（惯例 chunk 90，见 golden.ts:23）。
- **vitest 输出**：`pnpm -r test 2>&1 | grep -E "Tests" | tail -2` 快速确认两包结果。

## SDD 节奏（M1-M6 验证有效）

1. 计划提交 main → git worktree → session_move → sdd-workspace → 基线测试 → ledger（含 Rulings + Preflight 表）→ task-brief 全量生成。
2. 逐任务：实现子代理 → review-package → 审阅子代理 →（修复循环）→ ledger 更新 → 下一任务。**实现子代理永不并行派发。**
3. 全部任务完成后：最终整支评审（top 档，跨任务接缝 + deferred 分诊）→ 单个修复代理 → 一次 scoped 复审 → 无第二修复波（残余裁决 park 并汇报用户）。
4. 收尾：rulings 汇总给用户 → backlog 更新落盘 → 删除 SDD workspace → finishing-a-development-branch 三选项（用户至今全选"合并到 main 本地"）。
5. 合并流程：整树杀 dev server → merge → 合并后全量测试 → 删 worktree+分支 → build web → 应用新迁移 → 重启 8787 → health 验证。

## 项目特定

- 主仓本地 D1 有用户的真实账号（admin）与"GSOL Search"项目 + 演示数据（scripts/demo/ 可重放）。
- 演示成员（rater/arbitrator）密码为占位符，需在成员页"重置密码"后才能登录。
- 凭证加密需 `packages/worker/.dev.vars` 配 CREDENTIAL_KEY（参照 .dev.vars.example；M6 起）。
- 欠账（发布前必做）：真实 Cloudflare 部署冒烟（SPA deep link、生产 KV 节流续期、迁移 --remote、secret 配置、队列创建）——无真实账号，见 docs/backlog.md。
