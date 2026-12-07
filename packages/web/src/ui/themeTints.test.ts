import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const status = read("src/ui/patterns/StatusBadge.vue");
const modeCard = read("src/ui/patterns/ModeCard.vue");
const gradeScale = read("src/ui/patterns/GradeScale.vue");
const layout = read("src/components/AppLayout.vue");
const login = read("src/pages/LoginPage.vue");
const theme = read("src/ui/theme.css");

describe("text on tint", () => {
  it("uses on-tint variants in the base components", () => {
    expect(status).toContain("color: var(--accent-on-tint)");
    expect(status).toContain("color: var(--success-on-tint)");
    expect(status).toContain("color: var(--warning-on-tint)");
    expect(status).toContain("color: var(--danger-on-tint)");
    expect(modeCard).toContain("color: var(--accent-on-tint)");
    expect(layout).toContain("color: var(--accent-on-tint)");
    expect(login).toContain("color: var(--accent-on-tint)");
  });

  it("uses on-grade for selected grade blocks", () => {
    expect(gradeScale).toContain("color: var(--on-grade)");
    expect(login).toContain("color: var(--on-grade)");
  });

  it("maps Element Plus alert/message/tag/select text to on-tint", () => {
    for (const fragment of [
      ".el-alert--success.is-light .el-alert__title",
      "--el-message-text-color: var(--success-on-tint)",
      "--el-tag-text-color: var(--success-on-tint)",
      ".el-select-dropdown__item.is-selected",
      "color: var(--accent-on-tint)",
    ]) {
      expect(theme).toContain(fragment);
    }
  });

  it("uses tag selectors that beat Element Plus specificity", () => {
    for (const tone of ["primary", "success", "warning", "danger", "error", "info"]) {
      expect(theme).toContain(`.el-tag.el-tag--${tone}`);
    }
  });
});
