import { loadConfig } from "./config";
import { startServer } from "./runtime/bootstrap";
import { openPg } from "./runtime/open-pg";

const server = await startServer(loadConfig(), openPg);
console.log(`QueryJudge server listening on ${server.url}`);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`received ${signal}, shutting down`);
  try {
    await server.close();
    process.exit(0);
  } catch (err) {
    console.error("shutdown failed", err);
    process.exit(1);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
