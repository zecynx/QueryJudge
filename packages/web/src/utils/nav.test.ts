import { describe, expect, it } from "vitest";

import { buildNavSections } from "./nav";

function itemKeys(roles: string[], projectId: string | null): string[] {
  return buildNavSections(roles, projectId).flatMap((s) => s.items.map((i) => i.key));
}

describe("buildNavSections", () => {
  it("hides project sections when there is no project", () => {
    expect(buildNavSections(["rater"], null)).toEqual([]);
    // PM keeps the settings group (project management) even with no project.
    const pmSections = buildNavSections(["project_manager"], null);
    expect(pmSections.map((s) => s.key)).toEqual(["settings"]);
    expect(pmSections[0].items.map((i) => i.key)).toEqual(["projectManage"]);
  });

  it("groups: rater sees 标注台/评测轮次/我的记录/准入考试/查询库, no admin items", () => {
    const sections = buildNavSections(["rater"], "p1");
    expect(sections.map((s) => s.key)).toEqual(["work", "data"]);
    expect(itemKeys(["rater"], "p1")).toEqual(["rating", "rounds", "myRecords", "exam", "queries"]);
  });

  it("shows the arbitration desk to arbitrator, PM, and admin but not rater", () => {
    expect(itemKeys(["arbitrator"], "p1")).toContain("arbitration");
    expect(itemKeys(["project_manager"], "p1")).toContain("arbitration");
    expect(itemKeys(["tenant_admin"], "p1")).toContain("arbitration");
    expect(itemKeys(["rater"], "p1")).not.toContain("arbitration");
  });

  it("arbitrator sees exactly the arbitration desk, rounds, and query library", () => {
    expect(itemKeys(["arbitrator"], "p1")).toEqual(["arbitration", "rounds", "queries"]);
  });

  it("tenant_admin sees members; PM does not", () => {
    expect(itemKeys(["tenant_admin"], "p1")).toContain("members");
    expect(itemKeys(["project_manager"], "p1")).not.toContain("members");
  });

  it("paths are built with the given project id", () => {
    const items = buildNavSections(["rater"], "p1").flatMap((s) => s.items);
    expect(items.find((i) => i.key === "rating")?.path).toBe("/projects/p1/tasks");
    expect(items.find((i) => i.key === "queries")?.path).toBe("/projects/p1/queries");
    expect(items.find((i) => i.key === "rounds")?.path).toBe("/projects/p1/rounds");
  });

  it("PM+arbitrator sees the full management matrix without the rating desk", () => {
    expect(itemKeys(["project_manager", "arbitrator"], "p1")).toEqual([
      "arbitration",
      "rounds",
      "exam",
      "querySets",
      "queries",
      "performance",
      "golden",
      "searchSources",
      "llm",
      "projectManage",
    ]);
  });
});

describe("query sets nav item", () => {
  it("sits in the data section next to queries for PM/admin, hidden from raters", () => {
    expect(itemKeys(["project_manager"], "p1")).toContain("querySets");
    expect(itemKeys(["tenant_admin"], "p1")).toContain("querySets");
    expect(itemKeys(["rater"], "p1")).not.toContain("querySets");
    expect(itemKeys(["arbitrator"], "p1")).not.toContain("querySets");

    const pmSections = buildNavSections(["project_manager"], "p1");
    const dataSection = pmSections.find((s) => s.key === "data");
    expect(dataSection?.items.map((i) => i.key)).toEqual(["querySets", "queries"]);
    const workSection = pmSections.find((s) => s.key === "work");
    expect(workSection?.items.map((i) => i.key)).toContain("rounds");
    expect(dataSection?.items.map((i) => i.key)).not.toContain("rounds");
    const adminSection = pmSections.find((s) => s.key === "admin");
    expect(adminSection?.items.map((i) => i.key)).not.toContain("querySets");
  });

  it("builds the query-sets path with the project id", () => {
    const items = buildNavSections(["project_manager"], "p1").flatMap((s) => s.items);
    expect(items.find((i) => i.key === "querySets")?.path).toBe("/projects/p1/query-sets");
    expect(items.find((i) => i.key === "querySets")?.labelKey).toBe("layout.navQuerySets");
  });
});

describe("my records nav item", () => {
  it("shows myRecords to raters between rating and exam", () => {
    const keys = itemKeys(["rater"], "p1");
    expect(keys).toContain("myRecords");
    expect(keys.indexOf("rating")).toBeLessThan(keys.indexOf("myRecords"));
    expect(keys.indexOf("myRecords")).toBeLessThan(keys.indexOf("exam"));
  });

  it("does not show myRecords to PM/admin", () => {
    expect(itemKeys(["project_manager"], "p1")).not.toContain("myRecords");
    expect(itemKeys(["tenant_admin"], "p1")).not.toContain("myRecords");
    expect(itemKeys(["arbitrator"], "p1")).not.toContain("myRecords");
  });

  it("builds the my-records path with the project id", () => {
    const items = buildNavSections(["rater"], "p1").flatMap((s) => s.items);
    expect(items.find((i) => i.key === "myRecords")?.path).toBe("/projects/p1/my");
  });
});
