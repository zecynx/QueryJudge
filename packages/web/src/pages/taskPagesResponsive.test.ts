import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("task pages responsive contract", () => {
  it.each(["RatingPage.vue", "ArbitrationPage.vue"])("%s uses the default page shell for split workspace", (file) => {
    const source = read(`src/pages/${file}`);
    expect(source).toContain("qj-page");
    expect(source).not.toMatch(/max-width:\s*860px/);
  });
  it("ExamPage.vue uses the narrow page shell", () => {
    const source = read("src/pages/ExamPage.vue");
    expect(source).toContain("qj-page qj-page--narrow");
    expect(source).not.toMatch(/max-width:\s*860px/);
  });
  it("stacks the grade scale at 639 and the product card image", () => {
    const grade = read("src/ui/patterns/GradeScale.vue");
    expect(grade).toContain("@media (max-width: 639px)");
    expect(grade).not.toContain("@media (max-width: 599px)");
    const card = read("src/ui/patterns/QueryProductCard.vue");
    expect(card).toContain("@media (max-width: 639px)");
    expect(card).toMatch(/max-height:\s*240px/);
  });
  it("sticks and stretches the submit row on phones", () => {
    for (const file of ["src/components/GradingPanel.vue", "src/pages/ArbitrationPage.vue"]) {
      const source = read(file);
      expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?position:\s*sticky/s);
      expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?width:\s*100%/s);
    }
  });
});
