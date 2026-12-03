import { describe, expect, it } from "vitest";
import {
  attachmentKey,
  inlineAttachmentKey,
  isSafeObjectKey,
  isUuid,
  newId,
  newOpaqueToken,
  rawMessageKey,
} from "../src/ids";

describe("newId / isUuid", () => {
  it("produces v4 UUIDs", () => {
    const id = newId();
    expect(isUuid(id)).toBe(true);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("does not repeat across many calls", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newId()));
    expect(ids.size).toBe(200);
  });

  it("rejects non-UUID values", () => {
    for (const value of ["", "abc", "not-a-uuid", "00000000-0000-0000-0000-00000000000", "g0000000-0000-4000-8000-000000000000"]) {
      expect(isUuid(value)).toBe(false);
    }
  });
});

describe("newOpaqueToken", () => {
  it("returns lowercase hex of the requested byte length", () => {
    const token = newOpaqueToken(16);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(newOpaqueToken(8)).toHaveLength(16);
  });

  it("is unpredictable enough to use as a cursor", () => {
    expect(new Set(Array.from({ length: 50 }, () => newOpaqueToken())).size).toBe(50);
  });
});

describe("R2 key builders", () => {
  const mailboxId = "11111111-1111-4111-8111-111111111111";
  const messageId = "22222222-2222-4222-8222-222222222222";
  const attachmentId = "33333333-3333-4333-8333-333333333333";

  it("namespaces every prefix", () => {
    expect(rawMessageKey(mailboxId, messageId)).toBe(`raw/${mailboxId}/${messageId}.eml`);
    expect(attachmentKey(mailboxId, messageId, attachmentId)).toBe(
      `attachments/${mailboxId}/${messageId}/${attachmentId}`,
    );
    expect(inlineAttachmentKey(mailboxId, messageId, attachmentId)).toBe(
      `inline/${mailboxId}/${messageId}/${attachmentId}`,
    );
  });

  it("only produces keys that pass isSafeObjectKey", () => {
    expect(isSafeObjectKey(rawMessageKey(mailboxId, messageId))).toBe(true);
    expect(isSafeObjectKey(attachmentKey(mailboxId, messageId, attachmentId))).toBe(true);
    expect(isSafeObjectKey(inlineAttachmentKey(mailboxId, messageId, attachmentId))).toBe(true);
  });
});

describe("isSafeObjectKey", () => {
  it("accepts generated keys and nested paths", () => {
    expect(isSafeObjectKey("raw/abc/def.eml")).toBe(true);
    expect(isSafeObjectKey("attachments/a/b/c")).toBe(true);
    expect(isSafeObjectKey("exports/2026/report.csv")).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["absolute", "/raw/abc.eml"],
    ["trailing slash", "raw/abc/"],
    ["parent traversal", "raw/../secret"],
    ["embedded traversal", "raw/..%2fsecret"],
    ["backslash", "raw\\abc"],
    ["space", "raw/abc def"],
    ["query string", "raw/abc?x=1"],
    ["fragment", "raw/abc#x"],
    ["control characters", "raw/abc\u0000.eml"],
    ["newline", "raw/abc\n.eml"],
    ["too long", "a".repeat(513)],
  ])("rejects %s", (_label, value) => {
    expect(isSafeObjectKey(value)).toBe(false);
  });

  it("rejects a 513 character key but accepts 512", () => {
    expect(isSafeObjectKey("a".repeat(512))).toBe(true);
    expect(isSafeObjectKey("a".repeat(513))).toBe(false);
  });
});
