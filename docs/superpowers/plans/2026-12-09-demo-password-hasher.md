# Demo 专用轻量 PasswordHasher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `DEMO_MODE=true` 时把密码哈希切换为 PBKDF2-SHA256/1,000，保留旧 argon2 hash 的回退校验；正式实例与自部署继续使用 argon2id。

**Architecture:** 在 core 新增 demo hasher 和 `selectPasswordHasher` 选择器；Worker 与 Node 的 service 工厂按 `config.demoMode` 选择。Demo seed/reset 复用 `services.passwords`，因此自动使用弱 hasher。旧 `$argon2` hash 通过 fallback 继续可登录，部署后一次 reset 完成迁移。

**Tech Stack:** TypeScript, WebCrypto (`crypto.subtle`), Vitest, Cloudflare Workers (Miniflare), Node 22。

**Spec:** `docs/superpowers/specs/2026-12-09-demo-password-hasher-design.md`

## Global Constraints

- `DEMO_MODE` 按现有语义：仅当值字面为 `"true"` 时启用。
- PBKDF2-SHA256，1,000 次迭代，16 字节 salt，32 字节派生 key。
- Hash 格式固定为 `pbkdf2-sha256$1000$<hex-salt>$<hex-hash>`。
- 只有 `$argon2` 前缀的 hash 可以走 legacy verifier。
- 非 demo 路径必须继续使用 argon2id（`t=3, m=65536, p=1`）。
- 不新增依赖；不改 `PasswordHasher` 接口、数据库 schema、login/seed 路由。
- Node >= 22.12（使用全局 WebCrypto）。

## Review Focus

- 非 demo 路径（`DEMO_MODE` 未设或非 `"true"`）绝不能拿到弱 hasher；现有 argon2 断言必须继续通过。
- 部署后旧 `$argon2id$...` demo hash 必须仍能登录，不能出现登录中断。
- 任何畸形/未知 hash（`demo-no-login`、截断 PBKDF2、非法 hex）必须返回 false，不能抛异常。
- 错误密码对合法 PBKDF2 hash 必须返回 false。
- 手动 reset 与每日 03:17 cron reseed 必须写入 PBKDF2 hash，而不是继续写 argon2。

---

### Task 1: Core PBKDF2 demo hasher 与选择器

**Files:**
- Create: `packages/core/src/auth/password-hasher.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/password-hasher.test.ts`

**Interfaces:**
- Consumes: `PasswordHasher` from `packages/core/src/runtime/services.ts`.
- Produces:
  - `createDemoPasswordHasher(options?: { legacyVerify?: (hash: string, password: string) => Promise<boolean> }): PasswordHasher`
  - `selectPasswordHasher(demoMode: boolean, strong: PasswordHasher): PasswordHasher`
  - 两者从 `@queryjudge/core` 根入口导出。

- [ ] **Step 1: 写失败的测试**

创建 `packages/core/test/password-hasher.test.ts`：

```ts
import { describe, expect, it, vi } from "vitest";
import {
  createDemoPasswordHasher,
  selectPasswordHasher,
} from "../src/auth/password-hasher";
import type { PasswordHasher } from "../src/runtime/services";

describe("createDemoPasswordHasher", () => {
  it("hashes with PBKDF2-SHA256 at 1,000 iterations and verifies", async () => {
    const hasher = createDemoPasswordHasher();
    const hash = await hasher.hash("demo2026");
    expect(hash).toMatch(/^pbkdf2-sha256\$1000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    await expect(hasher.verify(hash, "demo2026")).resolves.toBe(true);
    await expect(hasher.verify(hash, "wrong")).resolves.toBe(false);
  });

  it("uses a fresh salt for each hash", async () => {
    const hasher = createDemoPasswordHasher();
    const [a, b] = await Promise.all([
      hasher.hash("demo2026"),
      hasher.hash("demo2026"),
    ]);
    expect(a).not.toBe(b);
    await expect(hasher.verify(a, "demo2026")).resolves.toBe(true);
    await expect(hasher.verify(b, "demo2026")).resolves.toBe(true);
  });

  it("fails closed on malformed hashes", async () => {
    const hasher = createDemoPasswordHasher();
    for (const hash of [
      "",
      "demo-no-login",
      "pbkdf2-sha256$1000$zz$00",
      "pbkdf2-sha256$abc$00$11",
      "pbkdf2-sha256$1000$00$11",
    ]) {
      await expect(hasher.verify(hash, "demo2026")).resolves.toBe(false);
    }
  });

  it("delegates legacy argon2 hashes to the fallback verifier", async () => {
    const legacyVerify = vi.fn(
      async (hash: string, password: string) =>
        hash === "$argon2id$legacy" && password === "demo2026",
    );
    const hasher = createDemoPasswordHasher({ legacyVerify });

    await expect(hasher.verify("$argon2id$legacy", "demo2026")).resolves.toBe(true);
    await expect(hasher.verify("$argon2id$legacy", "wrong")).resolves.toBe(false);
    expect(legacyVerify).toHaveBeenCalledTimes(2);

    const pbkdf2 = await hasher.hash("demo2026");
    legacyVerify.mockClear();
    await expect(hasher.verify(pbkdf2, "demo2026")).resolves.toBe(true);
    expect(legacyVerify).not.toHaveBeenCalled();
  });

  it("fails closed when the legacy verifier throws", async () => {
    const hasher = createDemoPasswordHasher({
      legacyVerify: async () => {
        throw new Error("bad hash");
      },
    });
    await expect(hasher.verify("$argon2id$broken", "demo2026")).resolves.toBe(false);
  });
});

describe("selectPasswordHasher", () => {
  const strong: PasswordHasher = {
    async hash(password: string): Promise<string> {
      return `$argon2id$strong$${password}`;
    },
    async verify(hash: string, password: string): Promise<boolean> {
      return hash === `$argon2id$strong$${password}`;
    },
  };

  it("returns the strong hasher outside demo mode", () => {
    expect(selectPasswordHasher(false, strong)).toBe(strong);
  });

  it("returns the PBKDF2 hasher in demo mode with legacy fallback", async () => {
    const hasher = selectPasswordHasher(true, strong);
    const hash = await hasher.hash("demo2026");
    expect(hash.startsWith("pbkdf2-sha256$1000$")).toBe(true);
    await expect(hasher.verify(hash, "demo2026")).resolves.toBe(true);
    await expect(
      hasher.verify("$argon2id$strong$demo2026", "demo2026"),
    ).resolves.toBe(true);
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm --filter @queryjudge/core exec vitest run test/password-hasher.test.ts`

Expected: FAIL，报找不到 `../src/auth/password-hasher`。

- [ ] **Step 3: 实现 hasher 与选择器**

创建 `packages/core/src/auth/password-hasher.ts`：

- 常量：`DEMO_PBKDF2_ITERATIONS = 1000`、salt 16 字节、key 32 字节、前缀 `pbkdf2-sha256`。
- `hash(password)`：
  - `crypto.getRandomValues(new Uint8Array(16))` 生成 salt。
  - `crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"])`。
  - `crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 1000 }, key, 256)`。
  - 将 salt 与派生结果编码为小写 hex，返回 `pbkdf2-sha256$1000$<salt>$<hash>`。
- `verify(hash, password)`：
  - 若不是 `pbkdf2-sha256$...` 格式且以 `$argon2` 开头，并且提供了 `legacyVerify`，`try/catch` 调用它；异常返回 `false`。
  - demo 格式按 `$` 拆成四段；迭代数必须是正整数，salt/hash 必须是合法 hex 且非空，否则返回 `false`。
  - 用 hash 中的迭代数重新派生，再与存储值做常量时间字节比较。
  - 其它情况一律返回 `false`。
- `selectPasswordHasher(demoMode, strong)`：
  - `demoMode` 为 false 时原样返回 `strong`（引用相等）。
  - 为 true 时返回 `createDemoPasswordHasher({ legacyVerify: (hash, password) => strong.verify(hash, password) })`。

在 `packages/core/src/index.ts` 增加：

```ts
export { createDemoPasswordHasher, selectPasswordHasher } from "./auth/password-hasher";
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `pnpm --filter @queryjudge/core exec vitest run test/password-hasher.test.ts`

Expected: PASS（5 个 `createDemoPasswordHasher` 测试 + 2 个 selector 测试）。

- [ ] **Step 5: 类型检查**

Run: `pnpm --filter @queryjudge/core typecheck`

Expected: 退出码 0。

- [ ] **Step 6: 提交**

```bash
git add packages/core/src/auth/password-hasher.ts packages/core/src/index.ts packages/core/test/password-hasher.test.ts
git commit -m "feat: add demo-only PBKDF2 password hasher"
```

---

### Task 2: 接入 Worker / Node services，补 reset 断言与 README

**Files:**
- Modify: `packages/worker/src/adapters/cloudflare/services.ts`
- Modify: `packages/server/src/runtime/services.ts`
- Modify: `packages/worker/test/services.test.ts`
- Modify: `packages/worker/test/demo-reset.test.ts`
- Modify: `packages/server/test/services.test.ts`
- Modify: `README.md`（第 16 行后新增一条；第 80 行 `DEMO_MODE` 描述）

**Interfaces:**
- Consumes: `selectPasswordHasher` from `@queryjudge/core`（Task 1）；Worker 的 `argon2PasswordHasher`；Node 的 `createPasswordHasher()`。
- Produces: `buildServices` / `buildRuntime` 在 `config.demoMode === true` 时返回 demo hasher，否则保持原 argon2 hasher；无新增导出。

- [ ] **Step 1: 写失败的测试**

在 `packages/worker/test/services.test.ts` 的 `describe("buildServices")` 内追加：

```ts
  it("uses PBKDF2 in demo mode", async () => {
    const services = buildServices({ ...env, DEMO_MODE: "true" } as unknown as Env);
    const hash = await services.passwords.hash("demo2026");
    expect(hash.startsWith("pbkdf2-sha256$1000$")).toBe(true);
    await expect(services.passwords.verify(hash, "demo2026")).resolves.toBe(true);
    await expect(services.passwords.verify(hash, "wrong")).resolves.toBe(false);
  });

  it("accepts legacy argon2 hashes in demo mode", async () => {
    const strong = buildServices(env as unknown as Env).passwords;
    const legacy = await strong.hash("demo2026");
    const demo = buildServices({
      ...env,
      DEMO_MODE: "true",
    } as unknown as Env).passwords;
    await expect(demo.verify(legacy, "demo2026")).resolves.toBe(true);
  });
```

在 `packages/server/test/services.test.ts` 的 `describe("buildRuntime")` 内追加：

```ts
  it("uses PBKDF2 hashes in demo mode and argon2 otherwise", async () => {
    const demo = buildRuntime(
      loadConfig({ DEMO_MODE: "true" }),
      db,
      createSessionStore(raw),
    );
    const demoHash = await demo.services.passwords.hash("demo2026");
    expect(demoHash.startsWith("pbkdf2-sha256$1000$")).toBe(true);
    await expect(
      demo.services.passwords.verify(demoHash, "demo2026"),
    ).resolves.toBe(true);

    const prod = buildRuntime(loadConfig({}), db, createSessionStore(raw));
    const argonHash = await prod.services.passwords.hash("demo2026");
    expect(argonHash.startsWith("$argon2id$")).toBe(true);
  });
```

在 `packages/worker/test/demo-reset.test.ts` 的 `reseeds demo data and wipes visitor-created rows; idempotent counts` 测试里，第一次 reset 成功后追加：

```ts
    const [rater] = await db
      .select()
      .from(users)
      .where(eq(users.id, DEMO_RATER_USER_ID));
    expect(rater).toBeDefined();
    expect(rater.passwordHash.startsWith("pbkdf2-sha256$1000$")).toBe(true);
```

- [ ] **Step 2: 运行测试，确认失败**

Run:

```bash
pnpm --filter worker exec vitest run test/services.test.ts test/demo-reset.test.ts
pnpm --filter @queryjudge/server exec vitest run test/services.test.ts
```

Expected: Worker 的 demo hash 断言失败（当前仍以 `$argon2id$` 开头）；Server 的 demo hash 断言失败；reset 后的 rater hash 断言失败。

- [ ] **Step 3: 接入选择器**

`packages/worker/src/adapters/cloudflare/services.ts`：

- 从 `@queryjudge/core` 导入 `selectPasswordHasher`。
- 在 `buildServices` 里先构造 `config` 对象，再返回：

```ts
  const config = {
    masterKey: env.MASTER_KEY,
    credentialKey: env.CREDENTIAL_KEY,
    demoMode: env.DEMO_MODE === "true",
    demoResetToken: env.DEMO_RESET_TOKEN,
  };

  return {
    db: createDb(env),
    sessions: env.SESSIONS,
    passwords: selectPasswordHasher(config.demoMode, argon2PasswordHasher),
    config,
    // ...queues / workersAi 不变
  };
```

`packages/server/src/runtime/services.ts`：

- 从 `@queryjudge/core` 导入 `selectPasswordHasher`。
- 保留 `const passwords = createPasswordHasher();`，在 services 对象里改为：

```ts
    passwords: selectPasswordHasher(config.demoMode, passwords),
```

- 其它字段不变。

- [ ] **Step 4: 更新 README**

在 `README.md` 第 16 行（`DEMO_MODE` 说明）后新增一条：

```md
- demo 模式的密码哈希使用 PBKDF2-SHA256（1,000 次）以适配 Workers Free 的 10ms CPU 限制；仅适用于公开共享的 demo 账号，禁止用于真实租户
```

把第 80 行的 `DEMO_MODE` 描述改成：

```md
| `DEMO_MODE` | `false` | 演示数据播种、每日重置与轻量 demo 密码哈希；仅限公开演示实例，禁止用于真实租户 |
```

- [ ] **Step 5: 运行测试，确认通过**

Run:

```bash
pnpm --filter worker exec vitest run test/services.test.ts test/demo-reset.test.ts
pnpm --filter @queryjudge/server exec vitest run test/services.test.ts
```

Expected: 两个命令都 PASS。

- [ ] **Step 6: 类型检查**

Run:

```bash
pnpm --filter worker typecheck
pnpm --filter @queryjudge/server typecheck
```

Expected: 都退出码 0。

- [ ] **Step 7: 提交**

```bash
git add packages/worker/src/adapters/cloudflare/services.ts \
  packages/server/src/runtime/services.ts \
  packages/worker/test/services.test.ts \
  packages/worker/test/demo-reset.test.ts \
  packages/server/test/services.test.ts \
  README.md
git commit -m "feat: use PBKDF2 hashing for demo logins"
```

---

### Task 3: 全量验证、文档提交与 demo 迁移

**Files:**
- No code changes expected.
- Docs to commit: `docs/superpowers/specs/2026-12-09-demo-password-hasher-design.md`,
  `docs/superpowers/plans/2026-12-09-demo-password-hasher.md`.

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: verified branch; deployed demo reset to PBKDF2 (only after explicit user go-ahead).

- [ ] **Step 1: 跑全量测试**

Run:

```bash
pnpm --filter @queryjudge/core test
pnpm --filter worker test
pnpm --filter @queryjudge/server test
```

Expected: 三个 suite 全部通过。

- [ ] **Step 2: 全量类型检查**

Run:

```bash
pnpm --filter @queryjudge/core typecheck
pnpm --filter worker typecheck
pnpm --filter @queryjudge/server typecheck
```

Expected: 都退出码 0。

- [ ] **Step 3: 检查 diff**

Run: `git status --short && git diff --stat`

Expected: 只有本计划涉及的文件与两份 docs；没有意外改到 login/seed 路由、schema 或 web。

- [ ] **Step 4: 提交设计/计划文档**

```bash
git add docs/superpowers/specs/2026-12-09-demo-password-hasher-design.md \
  docs/superpowers/plans/2026-12-09-demo-password-hasher.md
git commit -m "docs: add demo password hasher design and plan"
```

- [ ] **Step 5: 部署并 reset（需要用户明确同意后才执行）**

先确认用户同意更新线上 demo，然后：

```bash
pnpm --filter worker exec wrangler deploy --env demo
TOKEN=$(cat .demo-reset-token)
curl -fsS -X POST https://queryjudge.wangzixin1113.workers.dev/api/demo/reset \
  -H "Authorization: Bearer $TOKEN"
```

Expected: deploy 成功；reset 返回 `{"ok":true}`。如果用户不打算现在部署，停在这里并交接部署步骤。

- [ ] **Step 6: 验证线上 CPU 与登录**

开一个终端：

```bash
pnpm --filter worker exec wrangler tail queryjudge --format json
```

另一个终端：

```bash
curl -sS -o /dev/null -w 'status=%{http_code} time=%{time_total}s\n' \
  -X POST https://queryjudge.wangzixin1113.workers.dev/api/auth/login \
  -H 'content-type: application/json' \
  --data '{"email":"demo-rater@queryjudge.dev","password":"demo2026"}'
```

Expected: `status=200`；tail 中该 login invocation 的 `outcome` 为 `ok`，`cpuTime` 从改造前的约 405ms 降到约 1–10ms。若仍看到数百 ms，检查是否走了 argon2 fallback（reset 是否成功 / 是否连到正确的 Worker）。
