import { describe, expect, it } from "vitest";
import {
  emailSchema,
  labelCreateSchema,
  mailboxCreateSchema,
  messageListSchema,
  messagePatchSchema,
  paginationSchema,
  passwordSchema,
  searchSchema,
  sendMessageSchema,
  senderRuleSchema,
  bulkActionSchema,
} from "../src/schemas";

const MAILBOX_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

describe("emailSchema", () => {
  it("trims and lowercases", () => {
    expect(emailSchema.parse("  Jane.Doe@Example.COM ")).toBe("jane.doe@example.com");
  });

  it.each(["jane@example.com", "jane+tag@sub.example.co.uk", "o'brien@example.com"])(
    "accepts %s",
    (value) => {
      expect(emailSchema.safeParse(value).success).toBe(true);
    },
  );

  it.each(["", "jane", "jane@example", "jane doe@example.com", "jane@example.com\nbcc:x@y.com"])(
    "rejects %j",
    (value) => {
      expect(emailSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe("passwordSchema", () => {
  it("accepts a strong password", () => {
    expect(passwordSchema.safeParse("Str0ngPassword").success).toBe(true);
  });

  it.each(["Short1", "alllowercase1", "ALLUPPERCASE1", "NoNumbersHere"])(
    "rejects %s",
    (value) => {
      expect(passwordSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe("mailboxCreateSchema", () => {
  it("normalises name and slug", () => {
    expect(mailboxCreateSchema.parse({ name: "  Team Inbox  ", slug: "  Team-Inbox " })).toEqual({
      name: "Team Inbox",
      slug: "team-inbox",
    });
  });

  it.each(["team_inbox", "team inbox", "-team", "team-", "a"])("rejects slug %j", (slug) => {
    expect(mailboxCreateSchema.safeParse({ name: "Team", slug }).success).toBe(false);
  });
});

describe("paginationSchema", () => {
  it("defaults to 25", () => {
    expect(paginationSchema.parse({})).toEqual({ limit: 25 });
  });

  it("coerces and bounds the limit", () => {
    expect(paginationSchema.parse({ limit: "50" }).limit).toBe(50);
    expect(paginationSchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(paginationSchema.safeParse({ limit: "101" }).success).toBe(false);
  });
});

describe("messageListSchema", () => {
  it("defaults the page size", () => {
    expect(messageListSchema.parse({ mailboxId: MAILBOX_ID })).toEqual({
      mailboxId: MAILBOX_ID,
      limit: 25,
    });
  });

  it("parses boolean query strings without the Boolean() trap", () => {
    const parsed = messageListSchema.parse({
      mailboxId: MAILBOX_ID,
      unreadOnly: "false",
      starredOnly: "true",
      hasAttachments: "0",
    });
    expect(parsed.unreadOnly).toBe(false);
    expect(parsed.starredOnly).toBe(true);
    expect(parsed.hasAttachments).toBe(false);
  });

  it("rejects non-UUID mailbox ids and unknown folders", () => {
    expect(messageListSchema.safeParse({ mailboxId: "nope" }).success).toBe(false);
    expect(messageListSchema.safeParse({ mailboxId: MAILBOX_ID, folderKind: "junk" }).success).toBe(false);
  });
});

describe("messagePatchSchema", () => {
  it("requires at least one change", () => {
    expect(messagePatchSchema.safeParse({}).success).toBe(false);
  });

  it("accepts a partial update", () => {
    expect(messagePatchSchema.parse({ isRead: true, addFlags: ["important"] })).toEqual({
      isRead: true,
      addFlags: ["important"],
    });
  });

  it("rejects unknown flags", () => {
    expect(messagePatchSchema.safeParse({ addFlags: ["explode"] }).success).toBe(false);
  });
});

describe("sendMessageSchema", () => {
  it("normalises recipients and defaults the subject", () => {
    const parsed = sendMessageSchema.parse({
      mailboxId: MAILBOX_ID,
      to: [{ name: " Jane ", email: "Jane@Example.COM" }],
    });
    expect(parsed.subject).toBe("");
    expect(parsed.to[0]).toEqual({ name: "Jane", email: "jane@example.com" });
  });

  it("accepts a bare recipient with a null display name", () => {
    const parsed = sendMessageSchema.parse({
      mailboxId: MAILBOX_ID,
      to: [{ name: null, email: "recipient@example.com" }],
      subject: "Hello",
      text: "Body",
    });
    expect(parsed.to[0]?.name).toBeNull();
  });

  it("requires at least one recipient", () => {
    expect(sendMessageSchema.safeParse({ mailboxId: MAILBOX_ID, to: [] }).success).toBe(false);
  });

  it("rejects invalid addresses and oversized bodies", () => {
    expect(
      sendMessageSchema.safeParse({ mailboxId: MAILBOX_ID, to: [{ email: "not-an-email" }] }).success,
    ).toBe(false);
    expect(
      sendMessageSchema.safeParse({
        mailboxId: MAILBOX_ID,
        to: [{ email: "a@example.com" }],
        text: "x".repeat(500_001),
      }).success,
    ).toBe(false);
  });

  it("caps the recipient list", () => {
    const to = Array.from({ length: 101 }, () => ({ email: "a@example.com" }));
    expect(sendMessageSchema.safeParse({ mailboxId: MAILBOX_ID, to }).success).toBe(false);
  });
});

describe("senderRuleSchema", () => {
  it.each(["@example.com", "user@example.com", "sub.example.co.uk"])("accepts %s", (pattern) => {
    expect(senderRuleSchema.safeParse({ pattern }).success).toBe(true);
  });

  it.each(["example", "not a domain", "*.example.com", "@"])("rejects %j", (pattern) => {
    expect(senderRuleSchema.safeParse({ pattern }).success).toBe(false);
  });
});

describe("labelCreateSchema", () => {
  it("accepts a six-digit hex colour", () => {
    expect(labelCreateSchema.parse({ name: "Clients", color: "#2563eb" })).toEqual({
      name: "Clients",
      color: "#2563eb",
    });
  });

  it("rejects short names and invalid colours", () => {
    expect(labelCreateSchema.safeParse({ name: "#fff", color: "#fff" }).success).toBe(false);
    expect(labelCreateSchema.safeParse({ name: "Ok", color: "red" }).success).toBe(false);
  });
});

describe("searchSchema", () => {
  it("trims the query and caps the limit", () => {
    expect(searchSchema.parse({ mailboxId: MAILBOX_ID, q: "  invoice  " })).toEqual({
      mailboxId: MAILBOX_ID,
      q: "invoice",
      limit: 20,
    });
    expect(searchSchema.safeParse({ mailboxId: MAILBOX_ID, q: "x", limit: "51" }).success).toBe(false);
  });
});

describe("bulkActionSchema", () => {
  it("requires at least one message", () => {
    expect(bulkActionSchema.safeParse({ messageIds: [], action: "read" }).success).toBe(false);
  });

  it("accepts a valid action", () => {
    expect(bulkActionSchema.parse({ messageIds: [MAILBOX_ID, OTHER_ID], action: "archive" })).toEqual({
      messageIds: [MAILBOX_ID, OTHER_ID],
      action: "archive",
    });
  });

  it("rejects unknown actions", () => {
    expect(bulkActionSchema.safeParse({ messageIds: [MAILBOX_ID], action: "shred" }).success).toBe(false);
  });
});
