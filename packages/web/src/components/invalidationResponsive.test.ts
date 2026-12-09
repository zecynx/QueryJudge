import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("invalidation and drilldown responsive", () => {
  it("renders mobile cards for the invalidation queue", () => {
    const queue = read("src/components/InvalidationQueue.vue");
    expect(queue).toContain("useIsPhone");
    expect(queue).toContain('class="queue-cards"');
    expect(queue).toContain("@media (max-width: 639px)");
    expect(queue).toContain("InvalidationCompare");
  });
  it("uses AppDialog with a title-bound header slot for the drilldown", () => {
    const drill = read("src/components/JudgmentDrilldown.vue");
    expect(drill).toContain("<AppDialog");
    expect(drill).not.toContain("<el-dialog");
    expect(drill).toContain('<template #header="{ titleId }">');
    expect(drill).toContain(':id="titleId"');
    expect(drill).toMatch(/@media \(max-width: 639px\)[\s\S]*?overflow-x:\s*auto/s);
  });
});
