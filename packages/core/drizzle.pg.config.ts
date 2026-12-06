import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  // drizzle-kit resolves `schema` relative to the process cwd, not this config
  // file. The documented command runs from packages/core, so the repo-root
  // `.build` output is two directories up.
  schema: "../../.build/core-pg/src/db/schema.ts",
  out: "./drizzle-pg",
});
