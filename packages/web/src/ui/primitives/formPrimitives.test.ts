import ElementPlus from "element-plus";
import {
  createApp,
  h,
  nextTick,
  reactive,
  ref,
  type App as VueApp,
  type Component,
} from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AppAlert,
  AppCheckbox,
  AppDatePicker,
  AppForm,
  AppFormItem,
  AppInput,
  AppNumberInput,
  AppPagination,
  AppPopconfirm,
  AppSelect,
  AppSwitch,
  AppTextarea,
  FilterBar,
} from "../index";

const mounted: VueApp[] = [];

function mount(
  component: Component,
  props: Record<string, unknown> = {},
  slots?: Record<string, () => unknown>,
): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp({ render: () => h(component, props, slots) });
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("AppForm", () => {
  it("validates and resets fields through its exposed API", async () => {
    const model = reactive({ name: "" });
    const formRef = ref<{
      validate: () => Promise<boolean>;
      resetFields: () => void;
    } | null>(null);

    const el = document.createElement("div");
    document.body.appendChild(el);
    const app = createApp({
      render: () =>
        h(
          AppForm,
          {
            ref: formRef,
            model,
            rules: {
              name: [{ required: true, message: "请输入名称", trigger: "blur" }],
            },
            labelPosition: "top",
          },
          {
            default: () => [
              h(
                AppFormItem,
                { label: "名称", prop: "name" },
                {
                  default: () =>
                    h(AppInput, {
                      modelValue: model.name,
                      "onUpdate:modelValue": (value: string) => {
                        model.name = value;
                      },
                    }),
                },
              ),
            ],
          },
        ),
    });
    app.use(ElementPlus);
    app.mount(el);
    mounted.push(app);
    await nextTick();

    expect(el.querySelector(".app-form")).not.toBeNull();
    expect(el.querySelector(".app-form--top")).not.toBeNull();
    expect(el.querySelector(".app-form-item")).not.toBeNull();
    expect(el.textContent).toContain("名称");

    await formRef.value?.validate().catch(() => undefined);
    await nextTick();

    model.name = "QueryJudge";
    await nextTick();
    formRef.value?.resetFields();
    await nextTick();
    expect(model.name).toBe("");
  });

  it("renders a form item error message", async () => {
    const el = mount(
      AppForm,
      { model: { name: "QueryJudge" } },
      {
        default: () =>
          h(
            AppFormItem,
            {
              label: "名称",
              prop: "name",
              error: "名称已存在",
            },
            { default: () => "QueryJudge" },
          ),
      },
    );
    await nextTick();

    await vi.waitFor(() => expect(el.textContent).toContain("名称已存在"));
  });
});

describe("AppTextarea", () => {
  it("renders the textarea contract and emits typed text", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppTextarea, {
      modelValue: "",
      rows: 5,
      maxlength: 120,
      placeholder: "请输入理由",
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    expect(el.querySelector(".app-textarea")).not.toBeNull();
    const textarea = el.querySelector("textarea");
    expect(textarea).not.toBeNull();
    expect(textarea?.getAttribute("rows")).toBe("5");
    expect(textarea?.getAttribute("maxlength")).toBe("120");
    expect(textarea?.placeholder).toBe("请输入理由");

    if (textarea) {
      textarea.value = "判定理由";
      textarea.dispatchEvent(new Event("input"));
    }
    await nextTick();

    expect(onUpdate).toHaveBeenCalledWith("判定理由");
  });
});

describe("AppSwitch", () => {
  it("emits the toggled boolean", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppSwitch, {
      modelValue: false,
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    const switchEl = el.querySelector<HTMLElement>(".app-switch");
    expect(switchEl).not.toBeNull();
    switchEl?.click();
    await nextTick();

    expect(onUpdate).toHaveBeenCalledWith(true);
  });
});

describe("AppCheckbox", () => {
  it("renders the label and emits the checked boolean", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppCheckbox, {
      modelValue: false,
      label: "启用",
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    expect(el.querySelector(".app-checkbox")).not.toBeNull();
    expect(el.textContent).toContain("启用");

    const input = el.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    input?.click();
    await nextTick();

    expect(onUpdate).toHaveBeenCalledWith(true);
  });
});

describe("AppDatePicker", () => {
  it("renders range placeholders and emits picked dates", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppDatePicker, {
      modelValue: null,
      type: "daterange",
      startPlaceholder: "开始日期",
      endPlaceholder: "结束日期",
      rangeSeparator: "至",
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    expect(el.querySelector(".app-date-picker")).not.toBeNull();
    const inputs = el.querySelectorAll<HTMLInputElement>(".app-date-picker input");
    expect(inputs[0]?.placeholder).toBe("开始日期");
    expect(inputs[1]?.placeholder).toBe("结束日期");
    expect(el.querySelector(".el-range-separator")?.textContent).toBe("至");

    inputs[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    await vi.waitFor(() => {
      expect(document.querySelectorAll(".el-date-table td.available").length).toBeGreaterThan(1);
    });

    const days = document.querySelectorAll<HTMLElement>(".el-date-table td.available");
    days[0]?.click();
    await nextTick();
    const laterDays = document.querySelectorAll<HTMLElement>(".el-date-table td.available");
    laterDays[laterDays.length - 1]?.click();

    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalled());
    const value = onUpdate.mock.calls[0]?.[0] as [Date, Date];
    expect(Array.isArray(value)).toBe(true);
    expect(value[0]).toBeInstanceOf(Date);
    expect(value[1]).toBeInstanceOf(Date);
  });
});

describe("AppPagination", () => {
  it("emits the next current page", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppPagination, {
      currentPage: 1,
      pageSize: 10,
      total: 30,
      "onUpdate:currentPage": onUpdate,
    });
    await nextTick();

    expect(el.querySelector(".app-pagination")).not.toBeNull();
    el.querySelector<HTMLElement>(".app-pagination .btn-next")?.click();
    await nextTick();

    expect(onUpdate).toHaveBeenCalledWith(2);
  });

  it("emits the selected page size", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppPagination, {
      currentPage: 1,
      pageSize: 10,
      total: 100,
      layout: "sizes, prev, pager, next",
      "onUpdate:pageSize": onUpdate,
    });
    await nextTick();

    el.querySelector<HTMLElement>(".app-pagination .el-select__wrapper")?.dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    await vi.waitFor(() => {
      const options = [...document.querySelectorAll(".el-select-dropdown__item")];
      expect(options.some((option) => option.textContent?.includes("20"))).toBe(true);
    });

    const option = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")].find(
      (item) => item.textContent?.includes("20"),
    );
    option?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith(20));
  });
});

describe("AppNumberInput", () => {
  it("emits model updates and clamps typed values to min/max", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppNumberInput, {
      modelValue: 2,
      min: 1,
      max: 4,
      step: 1,
      stepStrictly: true,
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    const input = el.querySelector<HTMLInputElement>(".app-number-input input");
    expect(input).not.toBeNull();
    input!.value = "3";
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith(3));

    onUpdate.mockClear();
    input!.value = "9";
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    input!.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith(4));
  });
});

describe("AppPopconfirm", () => {
  it("emits confirm and cancel from the popover actions", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const el = mount(
      AppPopconfirm,
      { title: "确认删除", onConfirm, onCancel },
      { default: () => h("button", { class: "trigger" }, "删除") },
    );
    await nextTick();

    el.querySelector<HTMLElement>(".trigger")?.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector(".el-popconfirm__action .el-button--primary"),
      ).not.toBeNull(),
    );
    document
      .querySelector<HTMLElement>(".el-popconfirm__action .el-button--primary")
      ?.click();
    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));

    el.querySelector<HTMLElement>(".trigger")?.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector(".el-popconfirm__action .el-button:not(.el-button--primary)"),
      ).not.toBeNull(),
    );
    document
      .querySelector<HTMLElement>(
        ".el-popconfirm__action .el-button:not(.el-button--primary)",
      )
      ?.click();
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  });
});

describe("AppAlert", () => {
  it("renders type, title, description, actions, and close event", async () => {
    const onClose = vi.fn();
    const el = mount(
      AppAlert,
      { type: "success", title: "保存成功", onClose },
      {
        default: () => "配置已保存",
        actions: () => "查看详情",
      },
    );
    await nextTick();

    const alert = el.querySelector(".app-alert");
    expect(alert).not.toBeNull();
    expect(alert?.classList.contains("app-alert--success")).toBe(true);
    expect(el.textContent).toContain("保存成功");
    expect(el.textContent).toContain("配置已保存");
    expect(el.textContent).toContain("查看详情");

    el.querySelector<HTMLElement>(".el-alert__close-btn")?.click();
    await nextTick();

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("FilterBar", () => {
  it("renders default and action slots", async () => {
    const el = mount(
      FilterBar,
      {},
      {
        default: () => "筛选控件",
        actions: () => "查询",
      },
    );
    await nextTick();

    expect(el.querySelector(".filter-bar")).not.toBeNull();
    expect(el.querySelector(".filter-bar__fields")?.textContent).toContain("筛选控件");
    expect(el.querySelector(".filter-bar__actions")?.textContent).toContain("查询");
  });
});

describe("AppInput form props", () => {
  it("forwards autocomplete, show-password, and clearable", async () => {
    const el = mount(AppInput, {
      modelValue: "secret",
      type: "password",
      autocomplete: "current-password",
      showPassword: true,
      clearable: true,
    });
    await nextTick();

    const input = el.querySelector<HTMLInputElement>("input");
    expect(input?.autocomplete).toBe("current-password");
    expect(input?.type).toBe("password");

    el.querySelector<HTMLElement>(".el-input__password")?.dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    await nextTick();

    expect(input?.type).toBe("text");
  });

  it("supports the native email input type", async () => {
    const el = mount(AppInput, {
      modelValue: "user@example.com",
      type: "email",
      autocomplete: "email",
    });
    await nextTick();

    const input = el.querySelector<HTMLInputElement>(".app-input input");
    expect(el.querySelector(".app-input--email")).not.toBeNull();
    expect(input?.type).toBe("email");
    expect(input?.autocomplete).toBe("email");
  });
});

describe("AppSelect form props", () => {
  it("supports filterable, allow-create option entry", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppSelect, {
      modelValue: "",
      options: [{ value: "a", label: "Alpha" }],
      filterable: true,
      allowCreate: true,
      clearable: true,
      placeholder: "选择或输入",
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    expect(el.querySelector(".app-select")).not.toBeNull();
    el.querySelector<HTMLElement>(".app-select .el-select__wrapper")?.dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    await nextTick();

    const input = document.querySelector<HTMLInputElement>(".el-select__input");
    expect(input).not.toBeNull();
    if (input) {
      input.value = "custom";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    await vi.waitFor(() => {
      const options = [...document.querySelectorAll(".el-select-dropdown__item")];
      expect(options.some((option) => option.textContent?.includes("custom"))).toBe(true);
    });

    const option = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")].find(
      (item) => item.textContent?.includes("custom"),
    );
    option?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith("custom"));
  });
});
