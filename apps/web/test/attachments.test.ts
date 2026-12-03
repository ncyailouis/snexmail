import { describe, expect, it } from "vitest";
import { isOutboxKey, outboxKey } from "../lib/attachments";

const MAILBOX = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("outbox attachment keys", () => {
  it("scopes keys to the mailbox", () => {
    const key = outboxKey(MAILBOX, "attachment-id");
    expect(isOutboxKey(MAILBOX, key)).toBe(true);
    expect(isOutboxKey(OTHER, key)).toBe(false);
  });

  it("rejects traversal, absolute keys and other prefixes", () => {
    expect(isOutboxKey(MAILBOX, `outbox/${MAILBOX}/../${OTHER}/x`)).toBe(false);
    expect(isOutboxKey(MAILBOX, `/outbox/${MAILBOX}/x`)).toBe(false);
    expect(isOutboxKey(MAILBOX, `raw/${MAILBOX}/x.eml`)).toBe(false);
    expect(isOutboxKey(MAILBOX, `outbox/${MAILBOX}/`)).toBe(false);
  });
});
