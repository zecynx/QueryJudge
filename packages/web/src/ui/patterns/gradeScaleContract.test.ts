import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import ElementPlus from "element-plus";
import { createApp, h, nextTick } from "vue";
import { afterEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import GradeScale from "./GradeScale.vue";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const gradeScale = read("src/ui/patterns/GradeScale.vue");
const locale = read("src/locales/zh-CN.ts");
const dashboard = read("src/pages/DashboardPage.vue");

afterEach(() => {
  document.body.innerHTML = "";
});

describe("GradeScale interaction contract", () => {
  it("does not let hover override the selected grade", () => {
    for (const grade of [0, 1, 2, 3]) {
      expect(gradeScale).toContain(
        `.grade-${grade}:not(.is-selected):hover:not(:disabled)`,
      );
    }
  });

  it("renders localized labels and keeps the group label localized", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const app = createApp(GradeScale, { modelValue: 0, levels: 4 });
    app.use(ElementPlus);
    app.use(i18n);
    app.mount(el);
    await nextTick();

    const group = el.querySelector(".grade-scale");
    expect(group?.getAttribute("aria-label")).toBe("相关度判分");
    expect(el.textContent).toContain("不相关");
    expect(el.textContent).toContain("完全满足");
    expect(gradeScale).toContain("useI18n");
    expect(gradeScale).toContain("page.rating.gradeScale${grade}");
    expect(locale).toContain("gradeScaleLabel: \"相关度判分\"");
    for (const key of ["gradeScale0", "gradeScale1", "gradeScale2", "gradeScale3"]) {
      expect(locale).toContain(`${key}:`);
    }

    app.unmount();
  });
});

describe("dashboard token-savings copy", () => {
  it("uses the locale instead of a hardcoded cascade hint", () => {
    expect(dashboard).not.toContain('hint="级联节省模型调用"');
    expect(dashboard).toContain("t('page.dashboard.kpi.tokenSavingsHint')");
    expect(locale).toContain("tokenSavingsHint:");
  });
});
