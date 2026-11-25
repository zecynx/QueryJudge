import { createMiddleware } from "hono/factory";
import type { AppEnv } from "./auth";

export interface TenantVariables {
  tenantId: string;
}

export type TenantAppEnv = {
  Bindings: AppEnv["Bindings"];
  Variables: AppEnv["Variables"] & TenantVariables;
};

/** Copies the tenant from the authenticated session onto
 * `c.set("tenantId", ...)`. Must run after `requireAuth`. Every business
 * query is then filtered with `eq(projects.tenantId, c.get("tenantId"))`,
 * so cross-tenant id access is indistinguishable from a missing row (404). */
export const tenantScope = createMiddleware<TenantAppEnv>(async (c, next) => {
  c.set("tenantId", c.get("session").tenantId);
  await next();
});
