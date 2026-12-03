import { describe, expect, it } from "vitest";
import {
  domainOf,
  findInvalidAddresses,
  formatAddress,
  isEmailAddress,
  localPartOf,
  maskEmail,
  normalizeEmail,
  normalizeEnvelopeSender,
  normalizeMessageId,
  parseAddress,
  parseAddressList,
  splitAddressList,
} from "../src/email";

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Jane.Doe@Example.COM ")).toBe("jane.doe@example.com");
  });
});

describe("isEmailAddress", () => {
  it.each([
    "jane@example.com",
    "jane.doe+tag@sub.example.co.uk",
    "o'brien@example.com",
    "x!#$%&'*+/=?^_`{|}~-@example.com",
  ])("accepts %s", (value) => {
    expect(isEmailAddress(value)).toBe(true);
  });

  it.each([
    "",
    "jane",
    "jane@",
    "@example.com",
    "jane@example",
    "jane@example.c",
    "jane doe@example.com",
    "jane@exa mple.com",
    "jane@example.com\r\nBcc: evil@example.com",
    "ja\ne@example.com",
    "jane@@example.com",
    `${"a".repeat(65)}@example.com`,
  ])("rejects %j", (value) => {
    expect(isEmailAddress(value)).toBe(false);
  });

  it("rejects header injection attempts", () => {
    expect(isEmailAddress("jane@example.com\nBcc: victim@example.com")).toBe(false);
    expect(isEmailAddress("jane@example.com\u0000")).toBe(false);
  });
});

describe("domain helpers", () => {
  it("extracts domain and local part", () => {
    expect(domainOf("Jane@Sub.Example.COM")).toBe("sub.example.com");
    expect(localPartOf("Jane@Sub.Example.COM")).toBe("jane");
    expect(domainOf("not-an-address")).toBe("");
  });
});

describe("splitAddressList", () => {
  it("keeps commas inside quoted display names and angle brackets", () => {
    expect(splitAddressList('"Doe, Jane" <jane@example.com>, bob@example.com')).toEqual([
      '"Doe, Jane" <jane@example.com>',
      "bob@example.com",
    ]);
  });

  it("handles escaped quotes", () => {
    expect(splitAddressList('"Doe \\"JD\\", Jane" <jane@example.com>, bob@example.com')).toHaveLength(2);
  });
});

describe("parseAddress", () => {
  it("parses a bare address", () => {
    expect(parseAddress("Jane@Example.com")).toEqual({ name: null, email: "jane@example.com" });
  });

  it("parses a display name", () => {
    expect(parseAddress("Jane Doe <Jane@Example.com>")).toEqual({
      name: "Jane Doe",
      email: "jane@example.com",
    });
  });

  it("strips quotes from the display name", () => {
    expect(parseAddress('"Jane, Doe" <jane@example.com>')).toEqual({
      name: "Jane, Doe",
      email: "jane@example.com",
    });
  });

  it("returns null for invalid input", () => {
    expect(parseAddress("Jane Doe")).toBeNull();
    expect(parseAddress("<not-an-email>")).toBeNull();
    expect(parseAddress("")).toBeNull();
  });
});

describe("parseAddressList", () => {
  it("drops invalid entries and de-duplicates", () => {
    const parsed = parseAddressList(
      '"Doe, Jane" <jane@example.com>, not-an-email, JANE@example.com, bob@example.com',
    );
    expect(parsed).toEqual([
      { name: "Doe, Jane", email: "jane@example.com" },
      { name: null, email: "bob@example.com" },
    ]);
  });

  it("reports invalid tokens", () => {
    expect(findInvalidAddresses("a@example.com, nope, b@example.com")).toEqual(["nope"]);
  });
});

describe("formatAddress", () => {
  it("quotes names that contain specials", () => {
    expect(formatAddress({ name: "Doe, Jane", email: "jane@example.com" })).toBe(
      '"Doe, Jane" <jane@example.com>',
    );
  });

  it("leaves simple names unquoted", () => {
    expect(formatAddress({ name: "Jane Doe", email: "jane@example.com" })).toBe(
      "Jane Doe <jane@example.com>",
    );
  });
});

describe("normalizeEnvelopeSender", () => {
  it("returns null for the null reverse path", () => {
    expect(normalizeEnvelopeSender("<>")).toBeNull();
    expect(normalizeEnvelopeSender("")).toBeNull();
    expect(normalizeEnvelopeSender(null)).toBeNull();
  });

  it("normalises valid senders", () => {
    expect(normalizeEnvelopeSender("Bounce@Example.com")).toBe("bounce@example.com");
  });
});

describe("normalizeMessageId", () => {
  it("strips angle brackets and lowercases", () => {
    expect(normalizeMessageId("<ABC@Example.COM>")).toBe("abc@example.com");
  });

  it("rejects empty and oversized values", () => {
    expect(normalizeMessageId("<>")).toBeNull();
    expect(normalizeMessageId(`${"a".repeat(1000)}@example.com`)).toBeNull();
  });
});

describe("maskEmail", () => {
  it("only reveals the first character", () => {
    expect(maskEmail("jane@example.com")).toBe("j***@example.com");
    expect(maskEmail("a@example.com")).toBe("a*@example.com");
  });

  it("returns invalid values unchanged", () => {
    expect(maskEmail("not-an-email")).toBe("not-an-email");
  });
});
