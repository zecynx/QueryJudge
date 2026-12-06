import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "../../.build/core-pg/src/db/schema.ts",
  out: "./drizzle-pg",
});
