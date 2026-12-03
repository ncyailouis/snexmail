import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";
import { HttpD1Database, type HttpD1Config } from "./http-d1";

/**
 * The Drizzle database type used by both runtimes.
 *
 * `createDatabase` accepts either a native D1 binding (Workers) or any object
 * with the same shape (the HTTP shim used on Vercel).
 */
export type Database = DrizzleD1Database<typeof schema>;

export interface CreateDatabaseOptions {
  /** Enables query logging; never log bound parameters that may contain PII. */
  logger?: boolean;
}

const drizzleFactory = drizzle as unknown as (
  client: unknown,
  config: { schema: typeof schema },
) => Database;

/**
 * Wraps a D1 client (binding or shim) in Drizzle.
 *
 * The cast is deliberate: `drizzle-orm/d1` types its client against Cloudflare
 * Workers globals, which the Next.js app does not load. At runtime the shim
 * implements the exact member set the driver calls (verified against
 * `drizzle-orm/d1/session.js`).
 */
export function createDatabase(client: unknown): Database {
  return drizzleFactory(client, { schema });
}

/**
 * Creates a Drizzle client backed by the D1 HTTP API. Intended for Vercel or
 * any environment without a Workers binding.
 */
export function createHttpDatabase(config: HttpD1Config): Database {
  return createDatabase(new HttpD1Database(config));
}

export { schema };
export type { HttpD1Config } from "./http-d1";
export { HttpD1Database, HttpD1Error, HttpD1PreparedStatement } from "./http-d1";
