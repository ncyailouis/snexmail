/**
 * A `D1Database`-shaped client that talks to Cloudflare's D1 HTTP API.
 *
 * Vercel serverless functions cannot use a Workers binding, so the Next.js app
 * reaches D1 over the REST API instead. Rather than maintaining a second query
 * path (for example `drizzle-orm/sqlite-proxy`), this class implements the small
 * part of the D1 interface that `drizzle-orm/d1` actually uses:
 *
 *   prepare(sql).bind(...params).run() / .all() / .raw() / .first()
 *   batch([...statements])
 *   exec(sql)
 *
 * Everything is routed through `POST .../raw`, which returns `columns` and
 * `rows` (arrays). Object rows are rebuilt from the column list so the shape
 * matches the Workers binding exactly, including inside `batch()`.
 *
 * The class intentionally does not depend on `@cloudflare/workers-types`: the
 * Next.js app compiles this file without those globals.
 */

const DEFAULT_API_BASE = "https://api.cloudflare.com/client/v4";
const DEFAULT_TIMEOUT_MS = 30_000;

export interface HttpD1Config {
  accountId: string;
  databaseId: string;
  /** API token with `D1 Read` + `D1 Write` for the target database. */
  apiToken: string;
  /** Override for tests or local proxies. */
  apiBaseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface D1HttpMeta {
  changed_db?: boolean;
  changes?: number;
  duration?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
  served_by_colo?: string;
  served_by_primary?: boolean;
  served_by_region?: string;
  size_after?: number;
  timings?: { sql_duration_ms?: number };
  [key: string]: unknown;
}

export interface D1HttpResult<T = Record<string, unknown>> {
  success: boolean;
  results: T[];
  meta: D1HttpMeta;
}

export interface D1HttpExecResult {
  count: number;
  duration: number;
}

interface RawEntry {
  success?: boolean;
  meta?: D1HttpMeta;
  results?: {
    columns?: string[];
    rows?: unknown[][];
  };
}

interface RawEnvelope {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  messages?: { code?: number; message?: string }[];
  result?: RawEntry[];
}

export type D1Param = string | number | boolean | bigint | null | Uint8Array;

function serializeParam(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") {
    // D1 numbers are IEEE-754 doubles; refuse values that would lose integer
    // precision instead of silently corrupting stored data.
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    if (value > max || value < -max) {
      throw new TypeError("D1 HTTP cannot bind bigint values outside the safe integer range");
    }
    return Number(value);
  }
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    throw new TypeError(
      "D1 HTTP does not support binary parameter binding; store blobs in R2 instead",
    );
  }
  if (value instanceof Date) return value.getTime();
  throw new TypeError(`D1 HTTP cannot bind parameter of type ${typeof value}`);
}

function rowsToObjects(entry: RawEntry | undefined): Record<string, unknown>[] {
  const columns = entry?.results?.columns;
  const rows = entry?.results?.rows;
  if (!columns || !rows) return [];
  return rows.map((row) => {
    const record: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i += 1) {
      const column = columns[i];
      if (column === undefined) continue;
      record[column] = row[i] ?? null;
    }
    return record;
  });
}

export class HttpD1Error extends Error {
  readonly status: number;
  readonly codes: number[];

  constructor(message: string, status: number, codes: number[] = []) {
    super(message);
    this.name = "HttpD1Error";
    this.status = status;
    this.codes = codes;
  }
}

export class HttpD1PreparedStatement {
  readonly sql: string;
  readonly params: unknown[];
  private readonly database: HttpD1Database;

  constructor(database: HttpD1Database, sql: string, params: unknown[] = []) {
    this.database = database;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): HttpD1PreparedStatement {
    return new HttpD1PreparedStatement(this.database, this.sql, values);
  }

  async all<T = Record<string, unknown>>(): Promise<D1HttpResult<T>> {
    const [entry] = await this.database.rawBatch([
      { sql: this.sql, params: this.params },
    ]);
    return {
      success: true,
      results: rowsToObjects(entry) as T[],
      meta: entry?.meta ?? {},
    };
  }

  async run<T = Record<string, unknown>>(): Promise<D1HttpResult<T>> {
    return this.all<T>();
  }

  async raw<T = unknown[]>(
    options?: { columnNames?: boolean },
  ): Promise<T[] | [string[], ...T[]]> {
    const [entry] = await this.database.rawBatch([
      { sql: this.sql, params: this.params },
    ]);
    const rows = (entry?.results?.rows ?? []) as T[];
    if (options?.columnNames === true) {
      return [entry?.results?.columns ?? [], ...rows];
    }
    return rows;
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const result = await this.all<Record<string, unknown>>();
    const row = result.results[0];
    if (row === undefined) return null;
    if (typeof colName === "string") {
      return (row[colName] as T | undefined) ?? null;
    }
    return row as T;
  }
}

export class HttpD1Database {
  private readonly config: Required<
    Pick<HttpD1Config, "accountId" | "databaseId" | "apiToken">
  > &
    Pick<HttpD1Config, "apiBaseUrl" | "fetch" | "timeoutMs">;

  constructor(config: HttpD1Config) {
    if (!config.accountId) throw new TypeError("HttpD1Database: accountId is required");
    if (!config.databaseId) throw new TypeError("HttpD1Database: databaseId is required");
    if (!config.apiToken) throw new TypeError("HttpD1Database: apiToken is required");
    this.config = config;
  }

  prepare(query: string): HttpD1PreparedStatement {
    return new HttpD1PreparedStatement(this, query);
  }

  async batch(statements: HttpD1PreparedStatement[]): Promise<D1HttpResult[]> {
    if (statements.length === 0) return [];
    const entries = await this.rawBatch(
      statements.map((statement) => ({
        sql: statement.sql,
        params: statement.params,
      })),
    );
    return entries.map((entry) => ({
      success: true,
      results: rowsToObjects(entry),
      meta: entry?.meta ?? {},
    }));
  }

  async exec(query: string): Promise<D1HttpExecResult> {
    const started = Date.now();
    const entries = await this.rawBatch([{ sql: query, params: [] }]);
    return { count: entries.length, duration: Date.now() - started };
  }

  /**
   * Internal: one or more statements in a single D1 `/raw` request. The REST
   * API does not document batch atomicity the way the Workers binding does, so
   * callers must not assume a rollback on partial failure.
   */
  async rawBatch(
    statements: { sql: string; params: unknown[] }[],
  ): Promise<RawEntry[]> {
    if (statements.length === 0) return [];
    const body =
      statements.length === 1
        ? {
            sql: statements[0]!.sql,
            params: statements[0]!.params.map(serializeParam),
          }
        : {
            batch: statements.map((statement) => ({
              sql: statement.sql,
              params: statement.params.map(serializeParam),
            })),
          };

    const envelope = await this.request(body);
    const result = envelope.result ?? [];
    if (statements.length === 1 && result.length === 0) {
      return [{ success: true }];
    }
    // A batch can return HTTP 200 with a per-entry failure. Never let that look
    // like a successful write to Drizzle.
    const failed = result.find((entry) => entry.success === false);
    if (failed) {
      throw new HttpD1Error("D1 statement failed inside a batch", 500);
    }
    return result;
  }

  private async request(body: unknown): Promise<RawEnvelope> {
    const base = (this.config.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, "");
    const url = `${base}/accounts/${encodeURIComponent(
      this.config.accountId,
    )}/d1/database/${encodeURIComponent(this.config.databaseId)}/raw`;

    const doFetch = this.config.fetch ?? fetch;
    const controller = new AbortController();
    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.apiToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      throw new HttpD1Error(
        error instanceof Error && error.name === "AbortError"
          ? `D1 request timed out after ${timeoutMs}ms`
          : `D1 request failed: ${error instanceof Error ? error.message : "network error"}`,
        0,
      );
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text();
    let envelope: RawEnvelope;
    try {
      envelope = JSON.parse(text) as RawEnvelope;
    } catch {
      throw new HttpD1Error(
        `D1 returned a non-JSON response (HTTP ${response.status})`,
        response.status,
      );
    }

    const errors = envelope.errors ?? [];
    if (!response.ok || envelope.success !== true) {
      const codes = errors
        .map((item) => item.code)
        .filter((code): code is number => typeof code === "number");
      const detail =
        errors
          .map((item) => item.message)
          .filter((message): message is string => typeof message === "string")
          .join("; ") || `HTTP ${response.status}`;
      throw new HttpD1Error(`D1 query failed: ${detail}`, response.status, codes);
    }

    return envelope;
  }
}
