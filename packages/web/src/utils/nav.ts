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
 * enforces 403). Without a current project the project-scoped work/data
 * entries disappear; the AI group keeps the tenant-level token shortcut, and
 * tenant-level settings entries stay.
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
    if (has(...PM_ADMIN)) {
      work.push({
        key: "performance",
        path: `${p}/performance`,
        labelKey: "layout.navPerformance",
      });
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
  }

  // The AI 评分员 config stays PM/admin only and needs a current project.
  const ai: NavItem[] = [];
  if (projectId && has(...PM_ADMIN)) {
    ai.push({
      key: "llm",
      path: `/projects/${projectId}/llm-configs`,
      labelKey: "layout.navLlm",
    });
  }
  if (ai.length > 0) {
    sections.push({ key: "ai", labelKey: "layout.navAi", items: ai });
  }

  // Every signed-in user owns API tokens; keep them in settings alongside
  // project management and members.
  const settings: NavItem[] = [];
  if (has(...PM_ADMIN)) {
    settings.push({ key: "projectManage", path: "/settings/projects", labelKey: "layout.navProjectManage" });
  }
  if (roles.includes("tenant_admin")) {
    settings.push({ key: "members", path: "/members", labelKey: "layout.navMembers" });
  }
  settings.push({ key: "tokens", path: "/settings/tokens", labelKey: "layout.navTokens" });
  sections.push({ key: "settings", labelKey: "layout.navSettings", items: settings });

  return sections;
}
