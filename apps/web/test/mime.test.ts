import { describe, expect, it } from "vitest";
import { buildRawMime, htmlToPlainText } from "../lib/mime";

const decoder = new TextDecoder();

function message(overrides: Partial<Parameters<typeof buildRawMime>[0]> = {}) {
  return buildRawMime({
    from: { name: "Sender", email: "sender@example.com" },
    to: [{ name: "Recipient", email: "recipient@example.com" }],
    cc: [],
    subject: "Hello",
    text: "Plain body",
    html: "<p>HTML body</p>",
    messageId: "abc123@example.com",
    date: new Date("2026-12-03T10:00:00Z"),
    attachments: [],
    ...overrides,
  });
}

describe("raw MIME writer", () => {
  it("writes a multipart message with plain and HTML alternatives", () => {
    const raw = decoder.decode(message());
    expect(raw).toContain("From: \"Sender\" <sender@example.com>");
    expect(raw).toContain("To: \"Recipient\" <recipient@example.com>");
    expect(raw).toContain("Message-ID: <abc123@example.com>");
    expect(raw).toContain("multipart/alternative");
    expect(raw).toContain("Content-Type: text/plain");
    expect(raw).toContain("Content-Type: text/html");
  });

  it("never lets a subject inject another header", () => {
    const raw = decoder.decode(
      message({ subject: "Invoice\r\nBcc: attacker@example.com" }),
    );
    expect(raw).not.toMatch(/\r\nBcc:/);
    expect(raw).toContain("Subject: Invoice Bcc: attacker@example.com");
  });

  it("includes attachments in a mixed part", () => {
    const raw = decoder.decode(
      message({
        attachments: [
          { filename: "note.txt", contentType: "text/plain", contentBase64: "aGVsbG8=" },
        ],
      }),
    );
    expect(raw).toContain("multipart/mixed");
    expect(raw).toContain('filename="note.txt"');
    expect(raw).toContain("aGVsbG8=");
  });

  it("converts HTML to readable text for the snippet", () => {
    const text = htmlToPlainText("<style>x{}</style><p>Hello &amp; welcome</p><p>Second</p>");
    expect(text).toBe("Hello & welcome\nSecond");
  });
});
