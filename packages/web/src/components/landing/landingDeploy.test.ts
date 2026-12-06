import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import DeployTopology from "./DeployTopology.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(DeployTopology as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("deploy topology", () => {
  it("shows self-host and Cloudflare options with the real stack", () => {
    const el = mount();

    expect(el.querySelectorAll(".deploy-option")).toHaveLength(2);
    for (const label of [
      "Docker",
      "Node 22",
      "SQLite",
      "PostgreSQL",
      "Cloudflare",
      "D1",
      "KV",
      "Queues",
      "AGPL-3.0",
    ]) {
      expect(el.textContent).toContain(label);
    }
  });
});
