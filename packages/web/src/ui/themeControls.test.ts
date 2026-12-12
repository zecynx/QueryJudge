import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const checkbox = read("src/ui/primitives/AppCheckbox.vue");
const switchSource = read("src/ui/primitives/AppSwitch.vue");
const datePicker = read("src/ui/primitives/AppDatePicker.vue");
const pagination = read("src/ui/primitives/AppPagination.vue");
const flowConsole = read("src/components/landing/FlowConsole.vue");
const theme = read("src/ui/theme.css");

describe("solid selected controls", () => {
  it("uses the fill token for checkbox and switch", () => {
    expect(checkbox).toContain("--el-checkbox-checked-bg-color: var(--accent-fill)");
    expect(checkbox).toContain("--el-checkbox-checked-input-border-color: var(--accent-fill)");
    expect(checkbox).toContain("--el-checkbox-checked-icon-color: var(--on-accent)");
    expect(switchSource).toContain("--el-switch-on-color: var(--accent-fill)");
  });

  it("uses the fill token for radio, pagination and date picker", () => {
    expect(theme).toContain(".el-radio-button");
    expect(theme).toContain("--el-radio-button-checked-bg-color: var(--accent-fill)");
    expect(theme).toContain("--el-radio-button-checked-text-color: var(--on-accent)");
    expect(theme).toContain(".el-radio__input.is-checked .el-radio__inner");
    expect(theme).toContain(".el-pager li.is-active");
    expect(theme).toContain("--el-datepicker-active-color: var(--accent-fill)");
    expect(pagination).toContain("background: var(--accent-fill)");
    expect(pagination).toContain("color: var(--on-accent)");
    expect(datePicker).toContain("--el-datepicker-active-color: var(--accent-fill)");
  });

  it("renders the console pseudo-button as an outlined illustration, not a live CTA", () => {
    expect(flowConsole).toContain("border: 1px dashed var(--line-strong)");
    expect(flowConsole).not.toContain("background: var(--accent-fill)");
  });
});
