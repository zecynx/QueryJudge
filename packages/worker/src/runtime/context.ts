import { createMiddleware } from "hono/factory";
import type { Context, Env as HonoEnv } from "hono";
import type { SessionData } from "../auth/session";
import type { DrizzleDb } from "../db/client";
import type { Env } from "../env";
import type { Services } from "./services";

export interface AuthVariables {
  session: SessionData;
  authMethod: "session" | "token";
}

export interface AppEnv {
  Bindings: Env; // transitional: Task 10 switches to Record<string, unknown>
  Variables: AuthVariables & { services: Services };
}

/** Any context whose variables carry request services. Hono's `Context` is
 * invariant in its env (because of `set`), so handlers on a richer env such
 * as `TenantAppEnv` would not be assignable to `Context<AppEnv>` directly. */
interface ServicesEnv extends HonoEnv {
  Variables: { services: Services };
}

/** Request-scoped services, installed by `withServices` at the app entry. */
export function services<E extends ServicesEnv>(c: Context<E>): Services {
  const value = c.get("services");
  if (!value) {
    throw new Error("services not initialized: withServices middleware missing");
  }
  return value;
}

export function dbFor<E extends ServicesEnv>(c: Context<E>): DrizzleDb {
  return services(c).db;
}

/** Builds the platform services once per request and stores them on the
 * context so handlers and domain code never touch raw bindings. */
export function withServices(
  buildServices: (
    bindings: Record<string, unknown>,
  ) => Services | Promise<Services>,
) {
  return createMiddleware<AppEnv>(async (c, next) => {
    c.set(
      "services",
      await buildServices(c.env as unknown as Record<string, unknown>),
    );
    await next();
  });
}
