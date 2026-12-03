import { defineConfig } from "drizzle-kit";

/**
 * Generates plain SQLite migration files that Cloudflare D1 can apply with
 * `wrangler d1 migrations apply`. D1 speaks SQLite, so the dialect is `sqlite`.
 */
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema.ts",
  out: "./migrations",
  strict: true,
  verbose: true,
});
