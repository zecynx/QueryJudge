import { createApp, nextTick, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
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

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import RoundCreateWizard from "./RoundCreateWizard.vue";

const apiMock = vi.mocked(api);

function mockApi() {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/search-sources") {
      return Promise.resolve({ items: [{ id: "ss1", name: "演示 ES" }] });
    }
    if (path === "/api/projects/p1/query-sets") {
      return Promise.resolve({
        sets: [{ id: "qs1", name: "核心基准集", member_count: 13 }],
      });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

const LLM_CONFIGS = {
  configs: [
    { id: "c1", name: "便宜模型", model: "cheap", prompt_version: 1, enabled: true },
    { id: "c2", name: "强模型", model: "strong", prompt_version: 1, enabled: true },
    { id: "c3", name: "停用模型", model: "off", prompt_version: 1, enabled: false },
  ],
};

const CALIBRATION_RUNS = {
  runs: [
    {
      id: "run-pass",
      llm_config_id: "c1",
      status: "done",
      model: "cheap",
      prompt_version: 1,
      confidence_gate: 1,
      created_at: "2026-12-01T00:00:00.000Z",
    },
  ],
};

function mockCascadeApi(calibrationRuns: { runs: unknown[] } = CALIBRATION_RUNS) {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/llm-configs") return Promise.resolve(LLM_CONFIGS);
    if (path === "/api/projects/p1/llm-calibrations") return Promise.resolve(calibrationRuns);
    if (path.startsWith("/api/projects/p1/queries?")) {
      return Promise.resolve({ queries: [], total: 0 });
    }
    if (path === "/api/projects/p1/rounds") {
      return Promise.resolve({
        round: { id: "r1", name: "级联轮", status: "draft", createdAt: "" },
      });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

const SINGLE_ENABLED_CONFIG = {
  configs: [
    { id: "c1", name: "便宜模型", model: "cheap", prompt_version: 1, enabled: true },
    { id: "c3", name: "停用模型", model: "off", prompt_version: 1, enabled: false },
  ],
};

function mockSingleConfigApi() {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/llm-configs") {
      return Promise.resolve(SINGLE_ENABLED_CONFIG);
    }
    if (path === "/api/projects/p1/llm-calibrations") return Promise.resolve({ runs: [] });
    if (path.startsWith("/api/projects/p1/queries?")) {
      return Promise.resolve({ queries: [], total: 0 });
    }
    if (path === "/api/projects/p1/rounds") {
      return Promise.resolve({
        round: { id: "r1", name: "人工轮", status: "draft", createdAt: "" },
      });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

function mountWizard() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(RoundCreateWizard as Component, {
    modelValue: true,
    projectId: "p1",
  });
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
}

function dlg(): HTMLElement {
  const dialog = document.querySelector(".el-dialog");
  if (!dialog) throw new Error("wizard dialog not rendered");
  return dialog as HTMLElement;
}

function fillName(name: string) {
  const input = dlg().querySelector("input:not([type=radio])") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, name);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function pickSourceMode(label: string) {
  const radio = [...dlg().querySelectorAll(".el-radio-button")].find((e) =>
    e.textContent?.includes(label),
  ) as HTMLElement;
  radio.click();
  await nextTick();
}

async function clickNext() {
  const button = [...dlg().querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "下一步",
  ) as HTMLButtonElement;
  button.click();
  await nextTick();
}

function formLabels(): string[] {
  return [...dlg().querySelectorAll(".el-form-item__label")].map(
    (e) => e.textContent?.trim() ?? "",
  );
}

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

/** File-mode step 1 → judging step: fills the pasted content and continues. */
async function goToJudging(
  content = "query,title\nq1,商品A",
  format?: "CSV" | "JSONL",
): Promise<void> {
  fillName("级联轮");
  await clickNext();
  await vi.waitFor(() =>
    expect(dlg().querySelector("textarea")).not.toBeNull(),
  );
  if (format) await pickSourceMode(format);
  const textarea = dlg().querySelector("textarea") as HTMLTextAreaElement;
  setNativeValue(textarea, content);
  await nextTick();
  await clickNext();
  await vi.waitFor(() =>
    expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/llm-configs"),
  );
}

async function pickJudgingMode(title: string): Promise<void> {
  const card = [...dlg().querySelectorAll(".mode-card")].find((e) =>
    e.textContent?.includes(title),
  ) as HTMLElement | undefined;
  if (!card) throw new Error(`mode card ${title} not found`);
  card.click();
  await nextTick();
}

function modeCard(title: string): HTMLElement {
  const card = [...dlg().querySelectorAll(".mode-card")].find((e) =>
    e.textContent?.includes(title),
  ) as HTMLElement | undefined;
  if (!card) throw new Error(`mode card ${title} not found`);
  return card;
}

function selectedModeCard(): HTMLElement {
  const card = dlg().querySelector(".mode-card--selected") as HTMLElement | null;
  if (!card) throw new Error("no judging mode card is selected");
  return card;
}

async function pickSelect(
  selector: string,
  popperClass: string,
  optionText: string,
): Promise<void> {
  (
    dlg().querySelector(`${selector} .el-select__wrapper`) as HTMLElement
  ).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const optionSelector = `.${popperClass} .el-select-dropdown__item`;
  await vi.waitFor(() => {
    const option = [...document.querySelectorAll(optionSelector)].find((o) =>
      o.textContent?.includes(optionText),
    );
    expect(option, `option ${optionText} should render`).toBeDefined();
  });
  [...document.querySelectorAll(optionSelector)]
    .find((o) => o.textContent?.includes(optionText))!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await nextTick();
}

async function setNumber(selector: string, value: string): Promise<void> {
  const input = dlg().querySelector(`${selector} input`) as HTMLInputElement;
  setNativeValue(input, value);
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new Event("blur", { bubbles: true }));
  await nextTick();
}

async function clickCreate(): Promise<void> {
  const button = [...dlg().querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "创建轮次",
  ) as HTMLButtonElement;
  button.click();
  await nextTick();
}

async function waitForCreate(): Promise<Record<string, unknown>> {
  await vi.waitFor(() =>
    expect(apiMock).toHaveBeenCalledWith(
      "/api/projects/p1/rounds",
      expect.anything(),
    ),
  );
  const call = apiMock.mock.calls.find(
    ([path]) => path === "/api/projects/p1/rounds",
  )!;
  const init = call[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("round create wizard query set binding", () => {
  it("shows the query set selector in search mode before a source is picked", async () => {
    mockApi();
    mountWizard();
    await nextTick();

    fillName("基准轮");
    await pickSourceMode("搜索源抓取");
    await clickNext();

    // Step 1 (search mode): sources loaded, no source selected yet.
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/search-sources"));
    await vi.waitFor(() => expect(formLabels()).toContain("搜索源"));

    expect(formLabels()).toContain(i18n.global.t("page.projectDetail.roundWizard.querySetLabel"));

    const placeholder = dlg().querySelector(".query-set-field .el-select__placeholder");
    expect(placeholder?.textContent).toContain(
      i18n.global.t("page.projectDetail.roundWizard.querySetPlaceholder"),
    );
  });

  it("hints in file mode that query set binding requires search mode", async () => {
    mockApi();
    mountWizard();
    await nextTick();

    const hint = i18n.global.t("page.projectDetail.roundWizard.querySetFileModeHint");
    // Default mode is file upload: the hint explains where query set binding lives.
    expect(dlg().textContent).toContain(hint);

    // Switching to search mode removes the hint (the selector itself appears at step 1).
    await pickSourceMode("搜索源抓取");
    expect(dlg().textContent).not.toContain(hint);
  });
});

describe("round create wizard llm_cascade mode", () => {
  it("shows the primary/secondary pickers and routing knobs for cascade", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickJudgingMode("AI 级联");

    const labels = formLabels();
    expect(labels).toContain("主力模型（便宜、全量）");
    expect(labels).toContain("兜底模型（强、按需）");
    expect(labels).toContain("置信度阈值");
    expect(labels).toContain("审计比例（%）");
    expect(labels).toContain("新类目升级比例（%）");
    expect(labels).toContain("重点类目");

    expect(dlg().textContent).toContain(
      "主力选便宜模型承担全量初评，兜底选强模型只复评疑难样本；两模型建议来自不同厂商以互相纠偏",
    );
  });

  it("rejects the same config picked as primary and secondary", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickJudgingMode("AI 级联");
    await pickSelect(".cascade-primary-select", "cascade-primary-popper", "强模型");
    await pickSelect(".cascade-secondary-select", "cascade-secondary-popper", "强模型");

    await clickCreate();

    expect(dlg().textContent).toContain(
      i18n.global.t("page.projectDetail.roundWizard.judging.cascadeConfigDistinct"),
    );
    expect(apiMock).not.toHaveBeenCalledWith(
      "/api/projects/p1/rounds",
      expect.anything(),
    );
  });

  it("submits llm_cascade with the default routing payload", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickJudgingMode("AI 级联");
    await pickSelect(".cascade-primary-select", "cascade-primary-popper", "便宜模型");
    await pickSelect(".cascade-secondary-select", "cascade-secondary-popper", "强模型");

    await clickCreate();
    const body = await waitForCreate();

    expect(body.judging).toEqual({
      mode: "llm_cascade",
      llm_config_ids: ["c1", "c2"],
      routing: {
        confidence_threshold: 0.8,
        audit_ratio: 0.1,
        new_category_ratio: 1,
        slice_categories: [],
      },
    });
  });

  it("submits custom routing values", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickJudgingMode("AI 级联");
    await pickSelect(".cascade-primary-select", "cascade-primary-popper", "便宜模型");
    await pickSelect(".cascade-secondary-select", "cascade-secondary-popper", "强模型");

    await setNumber(".cascade-confidence", "0.6");
    await setNumber(".cascade-audit", "20");
    await setNumber(".cascade-newcat", "50");

    await clickCreate();
    const body = await waitForCreate();

    expect(body.judging).toEqual({
      mode: "llm_cascade",
      llm_config_ids: ["c1", "c2"],
      routing: {
        confidence_threshold: 0.6,
        audit_ratio: 0.2,
        new_category_ratio: 0.5,
        slice_categories: [],
      },
    });
  });

  it("warns (without blocking) when the primary has no valid calibration", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickJudgingMode("AI 级联");
    await pickSelect(".cascade-primary-select", "cascade-primary-popper", "强模型");

    expect(dlg().textContent).toContain(
      i18n.global.t("page.projectDetail.roundWizard.judging.cascadePrimaryUncalibrated"),
    );
  });

  it.each([
    {
      name: "null gate",
      runs: [
        {
          id: "run-null",
          llm_config_id: "c1",
          status: "done",
          model: "cheap",
          prompt_version: 1,
          confidence_gate: null,
          created_at: "2026-12-02T00:00:00.000Z",
        },
      ],
    },
    {
      name: "failed gate",
      runs: [
        {
          id: "run-failed",
          llm_config_id: "c1",
          status: "done",
          model: "cheap",
          prompt_version: 1,
          confidence_gate: 0,
          created_at: "2026-12-02T00:00:00.000Z",
        },
      ],
    },
    {
      name: "older pass followed by newer failure",
      runs: [
        {
          id: "run-old-pass",
          llm_config_id: "c1",
          status: "done",
          model: "cheap",
          prompt_version: 1,
          confidence_gate: 1,
          created_at: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "run-new-fail",
          llm_config_id: "c1",
          status: "done",
          model: "cheap",
          prompt_version: 1,
          confidence_gate: 0,
          created_at: "2026-12-02T00:00:00.000Z",
        },
      ],
    },
  ])("warns for the primary's $name", async ({ runs }) => {
    mockCascadeApi({ runs });
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickJudgingMode("AI 级联");
    await pickSelect(".cascade-primary-select", "cascade-primary-popper", "便宜模型");

    expect(dlg().textContent).toContain(
      i18n.global.t("page.projectDetail.roundWizard.judging.cascadePrimaryUncalibrated"),
    );
  });

  it("hides the warning when the latest matching done run passes the gate", async () => {
    mockCascadeApi({
      runs: [
        {
          id: "run-old-fail",
          llm_config_id: "c1",
          status: "done",
          model: "cheap",
          prompt_version: 1,
          confidence_gate: 0,
          created_at: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "run-new-pass",
          llm_config_id: "c1",
          status: "done",
          model: "cheap",
          prompt_version: 1,
          confidence_gate: 1,
          created_at: "2026-12-02T00:00:00.000Z",
        },
      ],
    });
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickJudgingMode("AI 级联");
    await pickSelect(".cascade-primary-select", "cascade-primary-popper", "便宜模型");

    expect(dlg().textContent).not.toContain(
      i18n.global.t("page.projectDetail.roundWizard.judging.cascadePrimaryUncalibrated"),
    );
  });

  it("does not send routing for non-cascade modes", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    // Explicitly choose human; the default with two enabled configs is cascade.
    await pickJudgingMode("双人评");
    await clickCreate();
    const body = await waitForCreate();

    expect(body.judging).toEqual({ mode: "human", llm_config_ids: [] });
    expect((body.judging as Record<string, unknown>).routing).toBeUndefined();
  });
});

describe("round create wizard judging mode cards", () => {
  it("defaults to AI cascade when two configs are enabled", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();

    await vi.waitFor(() =>
      expect(selectedModeCard().textContent).toContain("AI 级联"),
    );
  });

  it("creates the round with llm_cascade by default when two configs are enabled", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    await pickSelect(".cascade-primary-select", "cascade-primary-popper", "便宜模型");
    await pickSelect(".cascade-secondary-select", "cascade-secondary-popper", "强模型");

    await clickCreate();
    const body = await waitForCreate();

    expect((body.judging as Record<string, unknown>).mode).toBe("llm_cascade");
  });

  it("defaults to human and disables the cascade card with one enabled config", async () => {
    mockSingleConfigApi();
    mountWizard();
    await nextTick();

    await goToJudging();

    await vi.waitFor(() =>
      expect(selectedModeCard().textContent).toContain("双人评"),
    );
    const cascade = modeCard("AI 级联");
    expect(cascade.classList.contains("mode-card--disabled")).toBe(true);
    expect(cascade.textContent).toContain(
      i18n.global.t("page.projectDetail.roundWizard.judging.cascadeNeedsTwoConfigs"),
    );
    expect(dlg().textContent).toContain(
      i18n.global.t("page.projectDetail.roundWizard.judging.cascadeSetupCta"),
    );
  });

  it("creates a human round by default with one enabled config", async () => {
    mockSingleConfigApi();
    mountWizard();
    await nextTick();

    await goToJudging();
    await clickCreate();
    const body = await waitForCreate();

    expect(body.judging).toEqual({ mode: "human", llm_config_ids: [] });
  });

  it("shows estimated human judgments once the valid file rows are known", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging(
      "query,product_id,title,rank\nq1,p1,商品A,1\nq2,p2,商品B,2\n",
    );

    await vi.waitFor(() => {
      expect(modeCard("双人评").textContent).toContain("4 次");
      expect(modeCard("AI + 人").textContent).toContain("2 次");
    });
  });

  it("does not guess the human estimate when the file cannot be parsed", async () => {
    mockCascadeApi();
    mountWizard();
    await nextTick();

    await goToJudging("{not jsonl", "JSONL");

    await vi.waitFor(() =>
      expect(modeCard("双人评").textContent).toContain("创建后计算"),
    );
  });
});
