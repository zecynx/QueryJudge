import { createApp } from "vue";
import ElementPlus from "element-plus";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly code: string,
    ) {
      super(code);
      this.name = "ApiError";
    }
  },
}));

vi.mock("element-plus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("element-plus")>();
  return {
    ...actual,
    ElMessageBox: { ...actual.ElMessageBox, confirm: vi.fn() },
  };
});

import { api } from "../api/client";
import { ElMessageBox } from "element-plus";
import { i18n } from "../i18n";
import ApiTokensPage from "./ApiTokensPage.vue";

const apiMock = vi.mocked(api);
const confirmMock = vi.mocked(ElMessageBox.confirm);

const TOKENS = [
  {
    id: "t1",
    name: "CI 部署",
    prefix: "qj_aaa",
    createdAt: "2026-12-01T08:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
  },
  {
    id: "t2",
    name: "本地脚本",
    prefix: "qj_bbb",
    createdAt: "2026-12-02T08:00:00.000Z",
    lastUsedAt: "2026-12-03T08:00:00.000Z",
    revokedAt: null,
  },
];

/** Mounts the tokens page with the real i18n and Element Plus so table,
 * dialog, and message-box behavior runs as in production. */
async function mountPage() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(ApiTokensPage);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

function findButton(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === text,
  );
  expect(button, `button "${text}" should be rendered`).toBeDefined();
  return button as HTMLButtonElement;
}

/** Element Plus keeps a hidden measuring row for column slots, so the revoke
 *  action must come from the rendered table body. */
function findTableButton(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll("tbody td button")].find(
    (b) => b.textContent?.trim() === text,
  );
  expect(button, `table button "${text}" should be rendered`).toBeDefined();
  return button as HTMLButtonElement;
}

function setInput(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

beforeEach(() => {
  apiMock.mockReset();
  confirmMock.mockReset();
  document.body.innerHTML = "";
});

describe("API tokens page", () => {
  it("renders the token list with names and prefixes", async () => {
    apiMock.mockResolvedValue({ tokens: TOKENS });
    const el = await mountPage();

    await vi.waitFor(() => {
      expect(el.textContent).toContain("CI 部署");
      expect(el.textContent).toContain("本地脚本");
      expect(el.textContent).toContain("qj_aaa");
      expect(el.textContent).toContain("qj_bbb");
    });
    expect(apiMock).toHaveBeenCalledWith("/api/tokens");
  });

  it("explains MCP capabilities, setup, and the security boundaries", async () => {
    apiMock.mockResolvedValue({ tokens: [] });
    const el = await mountPage();

    await vi.waitFor(() => {
      expect(el.textContent).toContain("使用方法");
      expect(el.textContent).toContain("安全说明");
      expect(el.textContent).toContain("MCP 能做什么");
      expect(el.textContent).toContain("参与测评");
      expect(el.textContent).toContain("操作测评");
      expect(el.textContent).toContain("分析数据");
    });

    const codes = [...el.querySelectorAll(".snippet-code")].map((node) =>
      node.textContent?.trim(),
    );
    expect(codes).toHaveLength(3);
    expect(codes).toContain(
      'curl -H "Authorization: Bearer $QUERYJUDGE_API_TOKEN" "$QUERYJUDGE_BASE_URL/api/projects"',
    );
    expect(codes).toContain(
      "QUERYJUDGE_BASE_URL=https://queryjudge.example.com QUERYJUDGE_API_TOKEN=qj_... npx -y @queryjudge/mcp",
    );
    expect(codes).toContain(
      'claude mcp add queryjudge -e QUERYJUDGE_BASE_URL=https://queryjudge.example.com -e "QUERYJUDGE_API_TOKEN=<your-token>" -- npx -y @queryjudge/mcp',
    );
    expect(el.querySelectorAll(".snippet-head button")).toHaveLength(3);
    expect(el.textContent).toContain("最多保留 20 个有效 Token");
    expect(el.textContent).toContain("Token 管理（创建 / 吊销）仅接受浏览器 session");
    expect(el.textContent).toContain("其他 API 用 Token 调用时按所属用户角色鉴权");
    expect(el.textContent).toContain("租户管理员 Token 同样可以管理成员与项目");
    expect(el.textContent).not.toContain("API Token 无法调用");
  });

  it("creates a token and shows the plaintext exactly once with a warning", async () => {
    apiMock.mockImplementation((path: string, options?: RequestInit) => {
      if (path === "/api/tokens" && options?.method === "POST") {
        return Promise.resolve({
          id: "t3",
          name: "新 Token",
          prefix: "qj_new",
          token: "qj_new_plaintext_secret",
          createdAt: "2026-12-03T08:00:00.000Z",
        });
      }
      return Promise.resolve({ tokens: [] });
    });
    const el = await mountPage();

    await vi.waitFor(() =>
      expect(el.textContent).toContain("暂无 API Token"),
    );
    findButton("创建 Token").click();

    await vi.waitFor(() => {
      expect(document.querySelector(".el-dialog input")).not.toBeNull();
    });
    const input = document.querySelector(".el-dialog input") as HTMLInputElement;
    setInput(input, "新 Token");
    findButton("创建").click();

    await vi.waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        "/api/tokens",
        expect.objectContaining({ method: "POST" }),
      );
      expect(document.body.textContent).toContain("qj_new_plaintext_secret");
      expect(document.body.textContent).toContain("只显示一次");
    });
    const chip = document.querySelector(".one-time-secret");
    expect(chip?.textContent).toContain("qj_new_plaintext_secret");
    expect(chip?.classList.contains("token-value")).toBe(true);
    const postCall = apiMock.mock.calls.find(
      ([path, options]) =>
        path === "/api/tokens" && (options as RequestInit | undefined)?.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toEqual({ name: "新 Token" });
  });

  it("creates from the form submit path without a native navigation", async () => {
    apiMock.mockImplementation((path: string, options?: RequestInit) => {
      if (path === "/api/tokens" && options?.method === "POST") {
        return Promise.resolve({
          id: "t5",
          name: "表单提交",
          prefix: "qj_form",
          token: "qj_form_plaintext",
          createdAt: "2026-12-03T08:00:00.000Z",
        });
      }
      return Promise.resolve({ tokens: [] });
    });
    const el = await mountPage();

    await vi.waitFor(() => expect(el.textContent).toContain("暂无 API Token"));
    findButton("创建 Token").click();

    await vi.waitFor(() => {
      expect(document.querySelector(".el-dialog form")).not.toBeNull();
    });
    const input = document.querySelector(".el-dialog input") as HTMLInputElement;
    setInput(input, "表单提交");
    const form = document.querySelector<HTMLFormElement>(".el-dialog form")!;
    const submitEvent = new Event("submit", { bubbles: true, cancelable: true });

    // A single-text-input form is implicitly submitted by Enter; the page must
    // cancel that native navigation and route the same event through onCreate.
    const notCanceled = form.dispatchEvent(submitEvent);

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/tokens",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ name: "表单提交" }),
        }),
      ),
    );
    expect(notCanceled).toBe(false);
    expect(submitEvent.defaultPrevented).toBe(true);
  });

  it("issues only one POST when create is submitted repeatedly while pending", async () => {
    let resolvePost!: (value: {
      id: string;
      name: string;
      prefix: string;
      token: string;
      createdAt: string;
    }) => void;
    const postPromise = new Promise<{
      id: string;
      name: string;
      prefix: string;
      token: string;
      createdAt: string;
    }>((resolve) => {
      resolvePost = resolve;
    });
    let postCalls = 0;
    apiMock.mockImplementation((path: string, options?: RequestInit) => {
      if (path === "/api/tokens" && options?.method === "POST") {
        postCalls += 1;
        return postPromise;
      }
      return Promise.resolve({ tokens: [] });
    });
    const el = await mountPage();

    await vi.waitFor(() =>
      expect(el.textContent).toContain("暂无 API Token"),
    );
    findButton("创建 Token").click();

    await vi.waitFor(() => {
      expect(document.querySelector(".el-dialog input")).not.toBeNull();
    });
    const input = document.querySelector(".el-dialog input") as HTMLInputElement;
    setInput(input, "并发 Token");

    // Enter and the submit button are both live submission paths; neither may
    // start a second POST while the first one is still pending.
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    findButton("创建").click();
    findButton("创建").click();

    await vi.waitFor(() => expect(postCalls).toBe(1));
    expect(postCalls).toBe(1);

    resolvePost({
      id: "t4",
      name: "并发 Token",
      prefix: "qj_ccc",
      token: "qj_ccc_once",
      createdAt: "2026-12-03T08:00:00.000Z",
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("qj_ccc_once"),
    );
  });

  it("revokes a token after confirmation via DELETE", async () => {
    apiMock.mockResolvedValue({ tokens: TOKENS });
    confirmMock.mockResolvedValue("confirm");
    await mountPage();

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("CI 部署"),
    );
    findTableButton("吊销").click();

    await vi.waitFor(() => {
      expect(confirmMock).toHaveBeenCalled();
      expect(apiMock).toHaveBeenCalledWith("/api/tokens/t1", {
        method: "DELETE",
      });
    });
  });
});
