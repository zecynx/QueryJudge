import { serveStatic } from "@hono/node-server/serve-static";
import { createApp, type Services } from "@queryjudge/core";

/**
 * Mounts core's API app, then the built frontend. Static middleware runs
 * after core's routes so `/api/*` and `/v1/*` can never be shadowed by a
 * file, and the SPA fallback deliberately skips both API prefixes so unknown
 * API routes keep core's plain 404 instead of returning `index.html`.
 */
export function createHttpApp(deps: {
  services: Services;
  staticDir: string;
}): ReturnType<typeof createApp> {
  const app = createApp(() => deps.services);
  app.use("*", serveStatic({ root: deps.staticDir }));
  app.get("*", (c, next) => {
    const path = c.req.path;
    if (path === "/api" || path.startsWith("/api/") || path === "/v1" || path.startsWith("/v1/")) {
      return next();
    }
    return serveStatic({ root: deps.staticDir, path: "index.html" })(c, next);
  });
  return app;
}
