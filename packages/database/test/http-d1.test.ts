import { describe, expect, it } from "vitest";
import { HttpD1Database, HttpD1Error } from "../src/http-d1";

interface Captured {
  body: unknown;
}

function makeDb(
  responder: (body: unknown) => unknown,
): { db: HttpD1Database; captured: Captured[] } {
  const captured: Captured[] = [];
  const fakeFetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body ?? "{}")) as unknown;
    captured.push({ body });
    return new Response(JSON.stringify(responder(body)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const db = new HttpD1Database({
    accountId: "account",
    databaseId: "database",
    apiToken: "token",
    fetch: fakeFetch as typeof fetch,
  });
  return { db, captured };
}

const singleResult = {
  success: true,
  result: [
    {
      success: true,
      results: { columns: ["id", "count"], rows: [["abc", 2]] },
      meta: { changes: 0 },
    },
  ],
};

describe("D1 HTTP shim", () => {
  it("sends a single bound statement and rebuilds object rows", async () => {
    const { db, captured } = makeDb(() => singleResult);
    const result = await db
      .prepare("select id, count from t where id = ?")
      .bind("abc")
      .all();

    expect(captured[0]?.body).toEqual({
      sql: "select id, count from t where id = ?",
      params: ["abc"],
    });
    expect(result.results).toEqual([{ id: "abc", count: 2 }]);
  });

  it("returns positional rows from raw()", async () => {
    const { db } = makeDb(() => singleResult);
    const rows = await db.prepare("select id, count from t").raw();
    expect(rows).toEqual([["abc", 2]]);
  });

  it("uses the documented batch envelope for multiple statements", async () => {
    const { db, captured } = makeDb((body) => {
      const batch = (body as { batch: Array<{ sql: string }> }).batch;
      return {
        success: true,
        result: batch.map(() => ({
          success: true,
          results: { columns: ["id"], rows: [] },
          meta: {},
        })),
      };
    });

    await db.batch([
      db.prepare("insert into t values (?)").bind("a"),
      db.prepare("insert into t values (?)").bind("b"),
    ]);

    expect(captured[0]?.body).toEqual({
      batch: [
        { sql: "insert into t values (?)", params: ["a"] },
        { sql: "insert into t values (?)", params: ["b"] },
      ],
    });
  });

  it("serialises booleans to SQLite integers", async () => {
    const { db, captured } = makeDb(() => singleResult);
    await db.prepare("select ?").bind(true).all();
    expect(captured[0]?.body).toMatchObject({ params: [1] });
  });

  it("refuses binary parameters (blobs belong in R2)", async () => {
    const { db } = makeDb(() => singleResult);
    await expect(db.prepare("select ?").bind(new Uint8Array([1, 2])).all()).rejects.toThrow(
      /binary/i,
    );
  });

  it("surfaces Cloudflare errors as HttpD1Error", async () => {
    const fakeFetch = async (): Promise<Response> =>
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 7500, message: "no such table: messages" }],
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );

    const db = new HttpD1Database({
      accountId: "account",
      databaseId: "database",
      apiToken: "token",
      fetch: fakeFetch as typeof fetch,
    });

    await expect(db.prepare("select * from messages").all()).rejects.toBeInstanceOf(HttpD1Error);
  });
});
