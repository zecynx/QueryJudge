/**
 * Public demo-instance constants. The credentials are intentionally public:
 * the accounts are shared, role-limited demo logins (rater / project_manager
 * + arbitrator, never tenant_admin; write guard on destructive endpoints;
 * daily reseed). Displayed on the landing page so anyone can walk the real
 * system.
 */
export const DEMO_RATER_EMAIL = "demo-rater@queryjudge.dev";
export const DEMO_ADMIN_EMAIL = "demo-admin@queryjudge.dev";
export const DEMO_PASSWORD = "demo2026";
export const GITHUB_URL = "https://github.com/zecynx/queryjudge";

export type DemoRole = "rater" | "admin";

/** Credentials for the landing page's role-specific demo entries. */
export function demoCredentials(role: DemoRole): { email: string; password: string } {
  return {
    email: role === "rater" ? DEMO_RATER_EMAIL : DEMO_ADMIN_EMAIL,
    password: DEMO_PASSWORD,
  };
}
