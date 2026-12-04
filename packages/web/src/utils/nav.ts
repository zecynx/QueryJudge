export interface NavItem {
  key: string;
  path: string;
  labelKey: string;
}

export interface NavSection {
  key: "work" | "data" | "ai" | "settings";
  labelKey: string;
  items: NavItem[];
}

const PM_ADMIN = ["tenant_admin", "project_manager"];
const ARBITRATE = ["arbitrator", "tenant_admin", "project_manager"];
const EXAM_TAKERS = ["rater", "tenant_admin", "project_manager"];

/**
 * Builds the sidebar's grouped navigation for a role set and the current
 * project. Visibility mirrors the API's role gates (UX only — the API still
 * enforces 403). Without a current project the project-scoped groups
 * (work/data/ai) disappear; tenant-level settings entries stay.
 */
export function buildNavSections(roles: string[], projectId: string | null): NavSection[] {
  const has = (...allowed: string[]) => allowed.some((role) => roles.includes(role));
  const sections: NavSection[] = [];

  if (projectId) {
    const p = `/projects/${projectId}`;

    const work: NavItem[] = [
      { key: "dashboard", path: p, labelKey: "layout.navDashboard" },
    ];
    if (roles.includes("rater")) {
      work.push({ key: "rating", path: `${p}/tasks`, labelKey: "layout.navRating" });
    }
    if (has(...ARBITRATE)) {
      work.push({ key: "arbitration", path: `${p}/arbitration`, labelKey: "layout.navArbitration" });
    }
    work.push({ key: "rounds", path: `${p}/rounds`, labelKey: "layout.navRounds" });
    if (roles.includes("rater")) {
      work.push({ key: "myRecords", path: `${p}/my`, labelKey: "layout.navMyRecords" });
    }
    if (has(...EXAM_TAKERS)) {
      work.push({ key: "exam", path: `${p}/exam`, labelKey: "layout.navExam" });
    }
    sections.push({ key: "work", labelKey: "layout.navWork", items: work });

    const data: NavItem[] = [];
    // 查询集与查询库并列展示，但沿用 API 的 PM/admin 门禁（评分员不可见）。
    if (has(...PM_ADMIN)) {
      data.push({ key: "querySets", path: `${p}/query-sets`, labelKey: "layout.navQuerySets" });
    }
    data.push({ key: "queries", path: `${p}/queries`, labelKey: "layout.navQueries" });
    if (has(...PM_ADMIN)) {
      data.push({ key: "golden", path: `${p}/golden`, labelKey: "layout.navGolden" });
      data.push({
        key: "searchSources",
        path: `${p}/search-sources`,
        labelKey: "layout.navSearchSources",
      });
    }
    sections.push({ key: "data", labelKey: "layout.navData", items: data });

    if (has(...PM_ADMIN)) {
      sections.push({
        key: "ai",
        labelKey: "layout.navAi",
        items: [{ key: "llm", path: `${p}/llm-configs`, labelKey: "layout.navLlm" }],
      });
    }
  }

  const settings: NavItem[] = [];
  if (has(...PM_ADMIN) && projectId) {
    settings.push({
      key: "performance",
      path: `/projects/${projectId}/performance`,
      labelKey: "layout.navPerformance",
    });
  }
  if (has(...PM_ADMIN)) {
    settings.push({ key: "projectManage", path: "/settings/projects", labelKey: "layout.navProjectManage" });
  }
  if (roles.includes("tenant_admin")) {
    settings.push({ key: "members", path: "/members", labelKey: "layout.navMembers" });
  }
  if (settings.length > 0) {
    sections.push({ key: "settings", labelKey: "layout.navSettings", items: settings });
  }

  return sections;
}
