import { describe, expect, it } from "vitest";

import { buildNavSections } from "./nav";

function itemKeys(roles: string[], projectId: string | null): string[] {
  return buildNavSections(roles, projectId).flatMap((s) => s.items.map((i) => i.key));
}

function sectionKeys(roles: string[], projectId: string | null, key: string): string[] {
  const section = buildNavSections(roles, projectId).find((s) => s.key === key);
  return section?.items.map((i) => i.key) ?? [];
}

describe("buildNavSections", () => {
  it("keeps tenant settings and API tokens when there is no project", () => {
    const raterSections = buildNavSections(["rater"], null);
    expect(raterSections.map((s) => s.key)).toEqual(["settings"]);
    expect(raterSections[0].items.map((i) => i.key)).toEqual(["tokens"]);
    expect(raterSections[0].items[0].path).toBe("/settings/tokens");

    // PM keeps the settings group (project management + tokens) even with no project.
    const pmSections = buildNavSections(["project_manager"], null);
    expect(pmSections.map((s) => s.key)).toEqual(["settings"]);
    expect(pmSections[0].items.map((i) => i.key)).toEqual(["projectManage", "tokens"]);
  });

  it("gives raters the dashboard, rating desk, rounds, records, exam, query library, and tokens", () => {
    const sections = buildNavSections(["rater"], "p1");
    expect(sections.map((s) => s.key)).toEqual(["work", "data", "settings"]);
    expect(itemKeys(["rater"], "p1")).toEqual([
      "dashboard",
      "rating",
      "rounds",
      "myRecords",
      "exam",
      "queries",
      "tokens",
    ]);
  });

  it("shows the arbitration desk to arbitrator, PM, and admin but not rater", () => {
    expect(itemKeys(["arbitrator"], "p1")).toContain("arbitration");
    expect(itemKeys(["project_manager"], "p1")).toContain("arbitration");
    expect(itemKeys(["tenant_admin"], "p1")).toContain("arbitration");
    expect(itemKeys(["rater"], "p1")).not.toContain("arbitration");
  });

  it("arbitrator sees exactly the dashboard, arbitration desk, rounds, query library, and tokens", () => {
    expect(itemKeys(["arbitrator"], "p1")).toEqual([
      "dashboard",
      "arbitration",
      "rounds",
      "queries",
      "tokens",
    ]);
  });

  it("PM sees the full workbench matrix with a dedicated AI section", () => {
    const keys = itemKeys(["project_manager"], "p1");
    for (const key of [
      "dashboard",
      "arbitration",
      "rounds",
      "exam",
      "querySets",
      "queries",
      "golden",
      "searchSources",
      "llm",
      "tokens",
      "performance",
      "projectManage",
    ]) {
      expect(keys).toContain(key);
    }
    expect(sectionKeys(["project_manager"], "p1", "ai")).toEqual(["llm"]);
    expect(sectionKeys(["project_manager"], "p1", "work")).toContain("performance");
    expect(sectionKeys(["project_manager"], "p1", "settings")).toEqual(["projectManage", "tokens"]);
  });

  it("puts the dashboard first with the project home path", () => {
    const items = buildNavSections(["rater"], "p1").flatMap((s) => s.items);
    expect(items[0].key).toBe("dashboard");
    const dashboard = items.find((i) => i.key === "dashboard");
    expect(dashboard?.path).toBe("/projects/p1");
    expect(dashboard?.labelKey).toBe("layout.navDashboard");
  });

  it("tenant_admin sees members; PM does not", () => {
    expect(itemKeys(["tenant_admin"], "p1")).toContain("members");
    expect(itemKeys(["project_manager"], "p1")).not.toContain("members");
  });

  it("paths are built with the given project id", () => {
    const items = buildNavSections(["rater"], "p1").flatMap((s) => s.items);
    expect(items.find((i) => i.key === "dashboard")?.path).toBe("/projects/p1");
    expect(items.find((i) => i.key === "rating")?.path).toBe("/projects/p1/tasks");
    expect(items.find((i) => i.key === "queries")?.path).toBe("/projects/p1/queries");
    expect(items.find((i) => i.key === "rounds")?.path).toBe("/projects/p1/rounds");
  });

  it("PM+arbitrator sees the full management matrix without the rating desk", () => {
    expect(itemKeys(["project_manager", "arbitrator"], "p1")).toEqual([
      "dashboard",
      "arbitration",
      "rounds",
      "exam",
      "performance",
      "querySets",
      "queries",
      "golden",
      "searchSources",
      "llm",
      "projectManage",
      "tokens",
    ]);
  });
});

describe("API token nav item", () => {
  it("shows settings with tokens only to raters and arbitrators", () => {
    expect(sectionKeys(["rater"], "p1", "ai")).toEqual([]);
    expect(sectionKeys(["rater"], "p1", "settings")).toEqual(["tokens"]);
    expect(sectionKeys(["arbitrator"], "p1", "settings")).toEqual(["tokens"]);
  });

  it("shows AI 评分员 in AI and tokens in settings for PM and admin", () => {
    expect(sectionKeys(["project_manager"], "p1", "ai")).toEqual(["llm"]);
    expect(sectionKeys(["tenant_admin"], "p1", "ai")).toEqual(["llm"]);
    expect(sectionKeys(["project_manager"], "p1", "work")).toContain("performance");
    expect(sectionKeys(["project_manager"], "p1", "settings")).toEqual(["projectManage", "tokens"]);
    expect(sectionKeys(["tenant_admin"], "p1", "settings")).toEqual([
      "projectManage",
      "members",
      "tokens",
    ]);
  });

  it("builds the token path and label for the settings group", () => {
    const tokens = buildNavSections(["rater"], "p1")
      .flatMap((s) => s.items)
      .find((i) => i.key === "tokens");
    expect(tokens?.path).toBe("/settings/tokens");
    expect(tokens?.labelKey).toBe("layout.navTokens");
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
    expect(dataSection?.items.map((i) => i.key)).toEqual([
      "querySets",
      "queries",
      "golden",
      "searchSources",
    ]);
    const workSection = pmSections.find((s) => s.key === "work");
    expect(workSection?.items.map((i) => i.key)).toContain("rounds");
    expect(dataSection?.items.map((i) => i.key)).not.toContain("rounds");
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
