import { createPinia } from "pinia";
import {
  createApp,
  defineComponent,
  getCurrentInstance,
  h,
  nextTick,
  reactive,
  type Component,
} from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../test/viewport";

const mocks = vi.hoisted(() => ({
  route: null as null | {
    path: string;
    fullPath: string;
    params: Record<string, string>;
    query: Record<string, string>;
  },
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("../api/client", () => ({
  api: vi.fn().mockResolvedValue({
    projects: [{ id: "p1", name: "Project 1" }],
    demo: false,
  }),
  ApiError: class extends Error {},
}));

vi.mock("vue-router", () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));

import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import AppLayout from "./AppLayout.vue";

const route = reactive({
  path: "/projects/p1",
  fullPath: "/projects/p1",
  params: { id: "p1" } as Record<string, string>,
  query: {} as Record<string, string>,
});
mocks.route = route;

function mount(roles: string[] = []) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const pinia = createPinia();
  if (roles.length > 0) {
    useAuthStore(pinia).user = {
      id: "u1",
      email: "user@example.com",
      name: "User",
      roles,
    };
  }
  const app = createApp(AppLayout as Component);
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);

  const keys: unknown[] = [];
  app.component(
    "router-view",
    defineComponent({
      setup() {
        keys.push(getCurrentInstance()?.vnode.key);
        return () => h("div", { class: "stub-view" });
      },
    }),
  );

  app.mount(el);
  return { app, keys };
}

afterEach(() => {
  document.body.innerHTML = "";
  restoreViewport();
  route.path = "/projects/p1";
  route.fullPath = "/projects/p1";
  route.params = { id: "p1" };
  route.query = {};
});

describe("AppLayout routed page identity", () => {
  it("remounts the routed page when the project changes", async () => {
    mockViewport(1440);
    const { app, keys } = mount();
    await nextTick();
    expect(keys.at(-1)).toBe("p1:");

    route.path = "/projects/p2";
    route.fullPath = "/projects/p2";
    route.params = { id: "p2" };
    await nextTick();

    expect(keys.at(-1)).toBe("p2:");
    app.unmount();
  });

  it("remounts the routed page when the round changes", async () => {
    mockViewport(1440);
    route.path = "/projects/p1/rounds/r1";
    route.fullPath = "/projects/p1/rounds/r1";
    route.params = { id: "p1", roundId: "r1" };
    const { app, keys } = mount();
    await nextTick();
    expect(keys.at(-1)).toBe("p1:r1");

    route.path = "/projects/p1/rounds/r2";
    route.fullPath = "/projects/p1/rounds/r2";
    route.params = { id: "p1", roundId: "r2" };
    await nextTick();

    expect(keys.at(-1)).toBe("p1:r2");
    app.unmount();
  });

  it("deep-links the header create action into the round wizard", async () => {
    mockViewport(1440);
    const { app } = mount(["project_manager"]);
    await vi.waitFor(() => {
      expect(document.querySelector(".header-create-button")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".header-create-button")!.click();

    expect(mocks.push).toHaveBeenCalledWith("/projects/p1/rounds?create=1");
    app.unmount();
  });
});
