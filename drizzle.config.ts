import { defineConfig } from "drizzle-kit";

const rawUrl = process.env.DATABASE_URL || "./data/mytube.db";
const sqlitePath = rawUrl.startsWith("file:") ? rawUrl.slice(5) : rawUrl;

export default defineConfig({
  schema: "./drizzle/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: {
    url: sqlitePath,
  },
});
