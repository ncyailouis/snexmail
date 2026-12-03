import { createHttpDatabase, type Database } from "@mail/database";
import { serverEnv } from "./env";

/**
 * D1 over the Cloudflare REST API.
 *
 * The client is cached per server instance; `HttpD1Database` is stateless and
 * safe to share between requests, and every request carries its own fetch.
 */
let cached: Database | null = null;

export function getDb(): Database {
  if (cached) return cached;
  const env = serverEnv();
  cached = createHttpDatabase({
    accountId: env.cloudflare.accountId,
    databaseId: env.cloudflare.d1DatabaseId,
    apiToken: env.cloudflare.d1ApiToken,
  });
  return cached;
}

/** Test hook. */
export function resetDb(): void {
  cached = null;
}
