import { createPinia, setActivePinia } from "pinia";
import ElementPlus from "element-plus";
import { createApp, type App as VueApp, type Component } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));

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

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn() }),
}));

vi.mock("element-plus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("element-plus")>();
  return {
    ...actual,
    ElMessageBox: { ...actual.ElMessageBox, confirm: vi.fn() },
  };
});

import { ElMessageBox } from "element-plus";
import { api } from "../api/client";
import { i18n } from "../i18n";
import MembersPage from "./MembersPage.vue";
import ProjectManagementPage from "./ProjectManagementPage.vue";
import membersSource from "./MembersPage.vue?raw";
import tokensSource from "./ApiTokensPage.vue?raw";

const apiMock = vi.mocked(api);
const confirmMock = vi.mocked(ElMessageBox.confirm);
const mounted: VueApp[] = [];

const MEMBERS = [
  {
    id: "u1",
    email: "admin@example.com",
    name: "管理员",
    status: "active",
    createdAt: "2026-12-01T08:00:00.000Z",
    roles: ["tenant_admin"],
  },
  {
    id: "u2",
    email: "rater@example.com",
    name: "评分员",
    status: "disabled",
    createdAt: "2026-12-02T08:00:00.000Z",
    roles: ["rater", "arbitrator"],
  },
];

const PROJECTS = [
  { id: "p1", name: "项目一", createdAt: "2026-12-01T08:00:00.000Z" },
  { id: "p2", name: "项目二", createdAt: "2026-12-02T08:00:00.000Z" },
];

function mountPage(page: Component, withPinia = false): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(page);
  if (withPinia) {
    const pinia = createPinia();
    setActivePinia(pinia);
    app.use(pinia);
  }
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

function findButton(text: string, root: ParentNode = document): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

/** Element Plus keeps a hidden measuring row for column slots, so row-action
 *  lookups must stay inside the rendered table body. */
function findRowButton(
  text: string,
  root: ParentNode = document,
): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("tbody td button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function openSelect(wrapper: HTMLElement, label: string): Promise<void> {
  wrapper.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await vi.waitFor(() => {
    const options = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")];
    expect(options.some((option) => option.textContent?.trim() === label)).toBe(true);
  });
  const poppers = [...document.querySelectorAll<HTMLElement>(".el-select__popper")];
  const visible = poppers.filter((popper) => {
    const style = popper.getAttribute("style") ?? "";
    return !style.includes("display: none");
  });
  const root = visible.at(-1) ?? document;
  const option = [...root.querySelectorAll<HTMLElement>(".el-select-dropdown__item")].find(
    (item) => item.textContent?.trim() === label,
  );
  option!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

beforeEach(() => {
  apiMock.mockReset();
  confirmMock.mockReset();
  routerPush.mockReset();
  document.body.innerHTML = "";
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("members page", () => {
  it("renders localized roles and statuses with the reset action", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/members") return Promise.resolve({ members: MEMBERS });
      if (path === "/api/roles/available") {
        return Promise.resolve({ roles: ["tenant_admin", "project_manager", "rater", "arbitrator"] });
      }
      return Promise.resolve({});
    });

    const el = mountPage(MembersPage);
    await vi.waitFor(() => expect(el.textContent).toContain("admin@example.com"));

    expect(el.querySelector(".page-header__title")?.textContent).toContain("成员");
    expect(el.querySelector(".page-header__subtitle")?.textContent).toContain("角色、密码与账号状态");
    expect(el.querySelector(".data-table")?.textContent).toContain("租户管理员");
    expect(el.querySelector(".data-table")?.textContent).toContain("标注员");
    expect(el.querySelector(".data-table")?.textContent).toContain("仲裁员");
    expect(el.querySelector(".data-table")?.textContent).toContain("正常");
    expect(el.querySelector(".data-table")?.textContent).toContain("已禁用");
    expect(findRowButton("重置密码")).toBeDefined();
  });

  it("edits a member name and account status", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/members" && !options.method) return Promise.resolve({ members: MEMBERS });
      if (path === "/api/members/u1" && options.method === "PATCH") {
        return Promise.resolve({
          ...MEMBERS[0],
          name: "管理员二号",
          status: "disabled",
        });
      }
      if (path === "/api/roles/available") {
        return Promise.resolve({ roles: ["tenant_admin", "project_manager", "rater", "arbitrator"] });
      }
      return Promise.resolve({});
    });

    const el = mountPage(MembersPage);
    await vi.waitFor(() => expect(el.textContent).toContain("admin@example.com"));

    findRowButton("编辑")!.click();
    await vi.waitFor(() => expect(document.querySelector(".el-dialog")).not.toBeNull());

    typeInto(
      document.querySelector<HTMLInputElement>(".el-dialog .app-input input")!,
      "管理员二号",
    );
    await openSelect(
      document.querySelector<HTMLElement>(".el-dialog .app-select .el-select__wrapper")!,
      "已禁用",
    );
    findButton("保存")!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/members/u1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "管理员二号", status: "disabled" }),
      }),
    );
  });

  it("filters members by name or email", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/members") return Promise.resolve({ members: MEMBERS });
      if (path === "/api/roles/available") {
        return Promise.resolve({ roles: ["tenant_admin", "project_manager", "rater", "arbitrator"] });
      }
      return Promise.resolve({});
    });

    const el = mountPage(MembersPage);
    await vi.waitFor(() => expect(el.textContent).toContain("admin@example.com"));
    typeInto(el.querySelector<HTMLInputElement>(".filter-bar input")!, "rater@example.com");

    await vi.waitFor(() => {
      expect(el.querySelector(".data-table")?.textContent).toContain("rater@example.com");
      expect(el.querySelector(".data-table")?.textContent).not.toContain("admin@example.com");
    });
  });

  it("invites a member and reveals the initial password only once", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/members" && options.method === "POST") {
        return Promise.resolve({ initialPassword: "once-only-password" });
      }
      if (path === "/api/members") return Promise.resolve({ members: [] });
      if (path === "/api/roles/available") {
        return Promise.resolve({ roles: ["rater"] });
      }
      return Promise.resolve({});
    });

    const el = mountPage(MembersPage);
    await vi.waitFor(() => expect(el.querySelector(".empty-state")).not.toBeNull());

    findButton("邀请成员", el)!.click();
    await vi.waitFor(() => expect(document.querySelector(".el-dialog input")).not.toBeNull());

    const inputs = [...document.querySelectorAll<HTMLInputElement>(".el-dialog .app-input input")];
    typeInto(inputs[0]!, "new@example.com");
    typeInto(inputs[1]!, "新成员");
    await openSelect(document.querySelector<HTMLElement>(".el-dialog .app-select .el-select__wrapper")!, "标注员");

    findButton("邀请")!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain("once-only-password"));
    const postCall = apiMock.mock.calls.find(
      ([path, options]) =>
        path === "/api/members" && (options as RequestInit | undefined)?.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toEqual({
      email: "new@example.com",
      name: "新成员",
      role: "rater",
    });

    const chip = document.querySelector(".one-time-secret");
    expect(chip?.textContent).toContain("once-only-password");
    expect(chip?.classList.contains("password-value")).toBe(true);
  });

  it("resets a password through the row action and shows the one-time secret", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/members/u1/reset-password") {
        return Promise.resolve({ initialPassword: "reset-password-once" });
      }
      if (path === "/api/members") return Promise.resolve({ members: MEMBERS });
      if (path === "/api/roles/available") return Promise.resolve({ roles: [] });
      return Promise.resolve({});
    });

    const el = mountPage(MembersPage);
    await vi.waitFor(() => expect(el.textContent).toContain("admin@example.com"));

    const resetButtons = [...document.querySelectorAll<HTMLButtonElement>("tbody td button")].filter(
      (button) => button.textContent?.trim() === "重置密码",
    );
    resetButtons[0]!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain("reset-password-once"));
    expect(apiMock).toHaveBeenCalledWith("/api/members/u1/reset-password", {
      method: "POST",
    });
    expect(document.querySelector(".one-time-secret")?.textContent).toContain(
      "reset-password-once",
    );
  });

  it("shows the load error state with retry", async () => {
    let attempts = 0;
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/members") {
        attempts += 1;
        return attempts === 1 ? Promise.reject(new Error("boom")) : Promise.resolve({ members: [] });
      }
      if (path === "/api/roles/available") return Promise.resolve({ roles: [] });
      return Promise.resolve({});
    });

    const el = mountPage(MembersPage);
    await vi.waitFor(() => expect(el.querySelector(".error-state")).not.toBeNull());
    expect(el.textContent).toContain("成员列表加载失败");

    el.querySelector<HTMLButtonElement>(".error-state .app-button")!.click();
    await vi.waitFor(() => expect(el.querySelector(".empty-state")).not.toBeNull());
    expect(attempts).toBe(2);
  });
});

describe("project management page", () => {
  it("renders projects and opens the clicked row", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects") return Promise.resolve({ projects: PROJECTS });
      return Promise.resolve({});
    });

    const el = mountPage(ProjectManagementPage, true);
    await vi.waitFor(() => expect(el.textContent).toContain("项目一"));

    expect(el.querySelector(".page-header__title")?.textContent).toContain("项目");
    expect(el.querySelector(".page-header__subtitle")?.textContent).toContain("点击项目行");
    expect(el.querySelector(".data-table")?.textContent).toContain("项目二");

    el.querySelector<HTMLElement>("tbody tr")!.click();
    await vi.waitFor(() =>
      expect(routerPush).toHaveBeenCalledWith("/projects/p1/rounds"),
    );
  });

  it("filters projects by name", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects") return Promise.resolve({ projects: PROJECTS });
      return Promise.resolve({});
    });

    const el = mountPage(ProjectManagementPage, true);
    await vi.waitFor(() => expect(el.textContent).toContain("项目一"));
    typeInto(el.querySelector<HTMLInputElement>(".filter-bar input")!, "项目二");

    await vi.waitFor(() => {
      expect(el.querySelector(".data-table")?.textContent).toContain("项目二");
      expect(el.querySelector(".data-table")?.textContent).not.toContain("项目一");
    });
  });

  it("creates a project with the existing payload", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects" && options.method === "POST") {
        return Promise.resolve({ id: "p3", name: "新项目" });
      }
      if (path === "/api/projects") return Promise.resolve({ projects: [] });
      return Promise.resolve({});
    });

    const el = mountPage(ProjectManagementPage, true);
    await vi.waitFor(() => expect(el.querySelector(".empty-state")).not.toBeNull());

    findButton("新建项目", el)!.click();
    await vi.waitFor(() => expect(document.querySelector(".el-dialog input")).not.toBeNull());
    typeInto(document.querySelector<HTMLInputElement>(".el-dialog input")!, "新项目");
    findButton("创建")!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects", expect.objectContaining({ method: "POST" })),
    );
    const postCall = apiMock.mock.calls.find(
      ([path, options]) =>
        path === "/api/projects" && (options as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toEqual({ name: "新项目" });
  });

  it("renames and deletes through confirmations without opening the row", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1" && options.method === "PATCH") return Promise.resolve({});
      if (path === "/api/projects/p1" && options.method === "DELETE") return Promise.resolve({});
      if (path === "/api/projects") return Promise.resolve({ projects: [PROJECTS[0]] });
      return Promise.resolve({});
    });
    confirmMock.mockResolvedValue("confirm");

    const el = mountPage(ProjectManagementPage, true);
    await vi.waitFor(() => expect(el.textContent).toContain("项目一"));

    findRowButton("重命名", el)!.click();
    expect(routerPush).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.querySelector(".el-dialog input")).not.toBeNull());
    typeInto(document.querySelector<HTMLInputElement>(".el-dialog input")!, "改名后的项目");
    findButton("保存")!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/projects/p1",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    const patchCall = apiMock.mock.calls.find(
      ([path, options]) =>
        path === "/api/projects/p1" && (options as RequestInit | undefined)?.method === "PATCH",
    );
    expect(JSON.parse(String((patchCall?.[1] as RequestInit).body))).toEqual({
      name: "改名后的项目",
    });

    findRowButton("删除", el)!.click();
    await vi.waitFor(() => {
      expect(confirmMock).toHaveBeenCalled();
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1", { method: "DELETE" });
    });
    expect(routerPush).not.toHaveBeenCalled();
  });
});

describe("one-time secret chips", () => {
  it.each([
    ["members", membersSource],
    ["api tokens", tokensSource],
  ])("%s chip uses dark readable surface tokens", (_name, source) => {
    // Vitest does not apply SFC styles, so assert the scoped rule contract.
    const rule = source.match(/\.one-time-secret\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain("background: var(--surface-raised)");
    expect(rule![1]).toContain("color: var(--text)");
  });
});
