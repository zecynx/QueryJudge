import { createApp, h, nextTick, type Component } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../i18n";
import type { LandingCta } from "../../landing-cta";
import FooterCta from "./FooterCta.vue";

function mount(
  kind: LandingCta["kind"],
  options: { error?: boolean; onEnter?: (role: string) => void; onCta?: () => void } = {},
): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp({
    render: () =>
      h(FooterCta as Component, {
        kind,
        entering: false,
        error: options.error ?? false,
        onEnter: options.onEnter,
        onCta: options.onCta,
      }),
  });
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("landing footer CTA", () => {
  it("offers both demo roles without exposing credentials", () => {
    const el = mount("demo");

    expect(el.textContent).toContain("进入演示");
    expect(el.textContent).toContain("用演示账号直接进入，查看一轮完整评测。");
    expect(el.textContent).not.toContain("demo-rater");
    expect(el.textContent).not.toContain("demo2026");
    expect(el.textContent).toContain("以标注员身份体验");
    expect(el.textContent).toContain("以管理员身份体验");
  });

  it.each([
    ["login", "登录"],
    ["setup", "前往初始化"],
    ["console", "进入控制台"],
  ] as const)("uses self-host copy with a matching %s button", (kind, buttonLabel) => {
    const el = mount(kind);

    expect(el.textContent).toContain("开始你的第一轮评测");
    expect(el.textContent).toContain("登录或初始化实例，继续你的评测工作。");
    expect(el.textContent).not.toContain("进入演示");
    expect(el.textContent).not.toContain("demo-rater");
    expect(el.querySelector("button")?.textContent?.trim()).toBe(buttonLabel);
  });

  it("emits the chosen demo role, admin first", async () => {
    const onEnter = vi.fn();
    const el = mount("demo", { onEnter });
    const buttons = [...el.querySelectorAll("button")];

    expect(buttons[0].textContent?.trim()).toBe("以管理员身份体验");
    expect(buttons[0].className).toContain("app-button--primary");
    expect(buttons[1].textContent?.trim()).toBe("以标注员身份体验");

    buttons[0].click();
    buttons[1].click();
    await nextTick();

    expect(onEnter).toHaveBeenCalledWith("admin");
    expect(onEnter).toHaveBeenCalledWith("rater");
  });

  it("surfaces a demo login failure next to the footer buttons", () => {
    const el = mount("demo", { error: true });

    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("演示登录失败，请稍后重试");
  });

  it("emits the primary CTA for self-hosted instances", async () => {
    const onCta = vi.fn();
    const el = mount("login", { onCta });

    el.querySelector("button")?.click();
    await nextTick();

    expect(onCta).toHaveBeenCalledTimes(1);
  });
});
