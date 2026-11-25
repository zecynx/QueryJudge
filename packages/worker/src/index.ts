import { Hono } from "hono";
import type { Env } from "./env";
import authRoutes from "./routes/auth";
import membersRoutes from "./routes/members";
import projectsRoutes from "./routes/projects";

const app = new Hono<{ Bindings: Env }>();

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal_server_error" }, 500);
});

app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api/auth", authRoutes);
app.route("/api", membersRoutes);
app.route("/api/projects", projectsRoutes);

export default app;
