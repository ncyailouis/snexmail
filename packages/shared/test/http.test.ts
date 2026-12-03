import { describe, expect, it } from "vitest";
import {
  apiError,
  bytesToHex,
  ERROR_CODES,
  getClientIp,
  jsonOk,
  noContent,
  readJsonBody,
  timingSafeEqual,
} from "../src/http";

describe("apiError", () => {
  it("maps error codes to statuses and hides nothing extra", async () => {
    const response = apiError({ code: ERROR_CODES.notFound, message: "Mailbox not found." });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      error: { code: "not_found", message: "Mailbox not found." },
    });
  });

  it("includes details only when supplied", async () => {
    const response = apiError({
      code: ERROR_CODES.unprocessable,
      message: "Invalid input.",
      details: { field: "email" },
    });
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: { code: "unprocessable", message: "Invalid input.", details: { field: "email" } },
    });
  });

  it("honours explicit status and headers", () => {
    const response = apiError({
      code: ERROR_CODES.rateLimited,
      message: "Slow down.",
      status: 503,
      headers: { "retry-after": "30" },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("jsonOk / noContent", () => {
  it("returns JSON with no-store by default", async () => {
    const response = jsonOk({ ok: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("supports custom status and headers", () => {
    const response = jsonOk({ id: "1" }, { status: 201, headers: { location: "/api/x/1" } });
    expect(response.status).toBe(201);
    expect(response.headers.get("location")).toBe("/api/x/1");
  });

  it("returns an empty 204", async () => {
    const response = noContent();
    expect(response.status).toBe(204);
    await expect(response.text()).resolves.toBe("");
  });
});

describe("readJsonBody", () => {
  function jsonRequest(body: string, headers: Record<string, string> = {}): Request {
    return new Request("https://mail.example/api/test", {
      method: "POST",
      body,
      headers: { "content-type": "application/json", ...headers },
    });
  }

  it("parses a JSON object", async () => {
    const parsed = await readJsonBody(jsonRequest('{"hello":"world"}'));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toEqual({ hello: "world" });
  });

  it("accepts a charset suffix on the content type", async () => {
    const parsed = await readJsonBody(jsonRequest("{}", { "content-type": "application/json; charset=utf-8" }));
    expect(parsed.ok).toBe(true);
  });

  it("rejects non-JSON content types", async () => {
    const parsed = await readJsonBody(jsonRequest("{}", { "content-type": "text/plain" }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.response.status).toBe(400);
      const body = (await parsed.response.json()) as { error: { code: string } };
      expect(body.error.code).toBe("bad_request");
    }
  });

  it("rejects malformed JSON", async () => {
    const parsed = await readJsonBody(jsonRequest("{not json"));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.response.status).toBe(400);
  });

  it("rejects bodies over the ceiling", async () => {
    const parsed = await readJsonBody(jsonRequest('{"a":"0123456789"}'), 10);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.response.status).toBe(413);
      const body = (await parsed.response.json()) as { error: { code: string } };
      expect(body.error.code).toBe("payload_too_large");
    }
  });

  it("rejects an oversized declared content length before reading", async () => {
    const request = new Request("https://mail.example/api/test", {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json", "content-length": "999999" },
    });
    const parsed = await readJsonBody(request, 1024);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.response.status).toBe(413);
  });
});

describe("getClientIp", () => {
  it("uses the first forwarded address", () => {
    expect(getClientIp(new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }))).toBe("203.0.113.9");
  });

  it("falls back to Cloudflare and real-ip headers", () => {
    expect(getClientIp(new Headers({ "cf-connecting-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    expect(getClientIp(new Headers({ "x-real-ip": "192.0.2.7" }))).toBe("192.0.2.7");
  });

  it("returns null when nothing is present", () => {
    expect(getClientIp(new Headers())).toBeNull();
  });
});

describe("timingSafeEqual", () => {
  it("compares equal values", () => {
    expect(timingSafeEqual("abc123", "abc123")).toBe(true);
    expect(timingSafeEqual("", "")).toBe(true);
  });

  it("rejects different values and lengths", () => {
    expect(timingSafeEqual("abc123", "abc124")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
    expect(timingSafeEqual("", "a")).toBe(false);
  });
});

describe("bytesToHex", () => {
  it("pads each byte to two hex characters", () => {
    const bytes = new Uint8Array([0x00, 0x0f, 0xff, 0x80]);
    expect(bytesToHex(bytes.buffer)).toBe("000fff80");
  });
});
