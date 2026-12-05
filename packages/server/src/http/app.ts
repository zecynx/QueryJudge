import { serveStatic } from "@hono/node-server/serve-static";
import { createApp, type Services } from "@queryjudge/core";

/**
 * Mounts core's API app, then the built frontend. Static middleware runs
 * after core's routes so `/api/*` can never be shadowed by a file, and the
 * SPA fallback deliberately skips `/api/*` so unknown API routes keep core's
 * plain 404 instead of returning `index.html`.
 */
export function createHttpApp(deps: {
  services: Services;
  staticDir: string;
}): ReturnType<typeof createApp> {
  const app = createApp(() => deps.services);
  app.use("*", serveStatic({ root: deps.staticDir }));
  app.get("*", (c, next) => {
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) return next();
    return serveStatic({ root: deps.staticDir, path: "index.html" })(c, next);
  });
  return app;
}
