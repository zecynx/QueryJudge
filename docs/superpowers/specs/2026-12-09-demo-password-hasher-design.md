# Demo 专用轻量 PasswordHasher 设计（2026-12-09）

## 意图

官方 demo 跑在 Workers Free（10ms CPU/请求）。登录路径的 argon2id（64 MiB / t=3）
实测一次约 405ms CPU；偶发登录能靠平台弹性通过，但持续登录会触发 1102，每日
reseed 也会跑一次同样重的 hash。为 demo 换一个约 1ms 的 PBKDF2-SHA256/1,000
hasher，只在 `DEMO_MODE=true` 时启用；正式实例与自部署继续使用 argon2id。

## 目标 / 非目标

- 目标：`DEMO_MODE=true` 时 `services.passwords` 使用 PBKDF2-SHA256/1,000；
  登录与 reseed 的 CPU 降到约 1ms；旧 argon2 hash 仍可登录（回退），部署后一次
  reset 全部转为 PBKDF2。
- 非目标：不改 `PasswordHasher` 接口或数据库 schema；不改正式/自部署的 argon2
  参数；不做登录时懒 rehash（用户已选 A）；不引入新依赖。
- 反目标：任何非 `DEMO_MODE` 路径拿到弱 hasher；弱 hash 被真实租户使用。

## 关键事实（已侦查）

- `packages/worker/src/adapters/cloudflare/services.ts` 与
  `packages/server/src/runtime/services.ts` 都硬编码了 argon2 hasher；两边都已经
  构造 `config.demoMode`，按它切换即可。
- `seedDemoData`、Worker 的 `handleScheduled` 和 Node scheduler 都复用
  `services.passwords`，所以换 hasher 会同时覆盖登录与每日 reseed。
- 线上 demo 当前没有 Workers Paid 订阅；实测登录 `cpuTime=405ms`、
  `outcome=ok`，属于偶发超限被 Free 的弹性额度放过。
- demo seed 插入 `setup_state`，公开注册关闭；两个 demo 账号密码是公开的
  `demo2026`，弱 hash 不会保护任何真实凭据。
- 现有库中仍是 argon2 hash；直接换 PBKDF2 会让现有 demo 账号登录失败，直到
  下一次 03:17 的每日 reseed。

## 方案（用户已确认 A）

1. 新增 `packages/core/src/auth/password-hasher.ts`：
   - `createDemoPasswordHasher(options?: { legacyVerify?: (hash, password) => Promise<boolean> })`
     - WebCrypto PBKDF2-SHA256，1,000 次迭代，16 字节 salt，32 字节输出。
     - 编码格式 `pbkdf2-sha256$1000$<hex salt>$<hex hash>`；迭代数写入格式，
       便于以后调整参数而不破坏旧 hash。
     - `verify`：demo 格式 → derive + 常量时间比较；`$argon2` 前缀 →
       `legacyVerify`；其它格式或解析失败 → false（fail closed）。
   - `selectPasswordHasher(demoMode: boolean, strong: PasswordHasher): PasswordHasher`
     - `demoMode ? createDemoPasswordHasher({ legacyVerify: strong.verify }) : strong`。
2. Worker `buildServices`：先构造 config，再
   `selectPasswordHasher(config.demoMode, argon2PasswordHasher)`。
3. Node `buildRuntime`：同样使用
   `selectPasswordHasher(config.demoMode, createPasswordHasher())`。
4. 不改 seed / login 路由。部署后调用一次 `POST /api/demo/reset`
   （Bearer `DEMO_RESET_TOKEN`），把现有 argon2 hash 重种为 PBKDF2；即使不调用，
   旧 hash 也能通过 fallback 登录，次日 03:17 cron 会自动完成转换。
5. README 的 `DEMO_MODE` 说明补一句：demo 模式会启用弱哈希，仅限公开 demo
   数据，不能用于真实租户。

## 考虑过的其他方案

- B（登录成功时懒 rehash）：自愈、不依赖手动 reset，但 login 路由多一次 DB 写
  和相应测试；demo 只有两个账号且有每日 reseed，收益小，用户选 A。
- C（不兼容旧 hash）：实现更小，但 reset 失败或遗漏会锁死登录；否决。
- 升级 Workers Paid / 把 auth 移出 Worker：零代码弱化，但增加费用或架构改动；
  不符合本次“留在 Free”的目标。

## 测试

- 新增 `packages/core/test/password-hasher.test.ts`：
  - PBKDF2 roundtrip、错误密码、同一密码不同 salt、格式错误 fail closed。
  - `$argon2` 前缀走 `legacyVerify`；demo 格式不走。
  - `selectPasswordHasher(false, strong)` 返回原对象；`true` 返回 PBKDF2 且兼容
    legacy。
- `packages/worker/test/services.test.ts`：保留非 demo 的 argon2 断言；新增
  `DEMO_MODE=true` 时 hash 以 `pbkdf2-sha256$1000$` 开头、verify 正常；再用非
  demo 生成的 argon2 hash 验证 fallback。
- `packages/server/test/services.test.ts`：`DEMO_MODE=true` 时使用 PBKDF2；
  非 demo 仍为 argon2。
- 不新增真实 reset 测试；现有 demo reset / seed 测试已覆盖重种流程。

## 构建方式（我的决定）

- 先写测试再实现（TDD）。
- 直接 main 分支提交，沿用本仓库既定工作流。
- 代码合并后部署 demo 并执行一次 reset；如果暂不部署，合并即可，旧 hash 仍可
  登录，次日 cron 自动转换。

## 风险 / 备注

- PBKDF2 1,000 次对真实密码不安全。成立前提是公开 demo 凭据 + 注册关闭 +
  demo 写守卫；任何设置 `DEMO_MODE=true` 的实例都会变弱，README 必须写清楚。
- 弱 hasher 仍保留 argon2 fallback，所以 bundle 不会变小；目标是降低 CPU，
  不是减小体积。
- `DEMO_MODE` 目前只写在 `[env.demo]`；默认 `wrangler deploy` 和 Node 自部署
  （默认 `false`）不受影响。
