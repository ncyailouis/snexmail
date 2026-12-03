import { describe, expect, it } from "vitest";
import {
  canonicalSenderPattern,
  findMatchingSenderPattern,
  isSenderPattern,
  matchesAnySenderPattern,
  matchesSenderPattern,
  normalizeSenderPattern,
} from "../src/senders";

describe("normalizeSenderPattern", () => {
  it("lowercases and trims a full address", () => {
    expect(normalizeSenderPattern("  Billing@Example.COM ")).toEqual({
      kind: "address",
      value: "billing@example.com",
    });
  });

  it("normalizes a bare domain", () => {
    expect(normalizeSenderPattern("Example.COM")).toEqual({
      kind: "domain",
      value: "example.com",
    });
  });

  it.each(["@example.com", "*@example.com", "*.example.com"])(
    "strips blocklist decoration from %s",
    (input) => {
      expect(normalizeSenderPattern(input)).toEqual({ kind: "domain", value: "example.com" });
    },
  );

  it("unwraps angle brackets", () => {
    expect(normalizeSenderPattern("<user@example.com>")).toEqual({
      kind: "address",
      value: "user@example.com",
    });
  });

  it.each(["", "   ", "@", "*@", "not a domain", "example", "-example.com", "example.com-"])(
    "rejects %j",
    (input) => {
      expect(normalizeSenderPattern(input)).toBeNull();
    },
  );

  it("rejects overlong input", () => {
    expect(normalizeSenderPattern(`${"a".repeat(320)}@example.com`)).toBeNull();
  });

  it("rejects header-injection attempts", () => {
    expect(normalizeSenderPattern("user@example.com\nBcc: victim@example.com")).toBeNull();
  });
});

describe("isSenderPattern", () => {
  it("accepts addresses and domains", () => {
    expect(isSenderPattern("user@example.com")).toBe(true);
    expect(isSenderPattern("example.com")).toBe(true);
    expect(isSenderPattern("nonsense")).toBe(false);
  });
});

describe("canonicalSenderPattern", () => {
  it("returns the normalized value", () => {
    expect(canonicalSenderPattern("  @Example.COM ")).toBe("example.com");
  });
});

describe("matchesSenderPattern", () => {
  it("matches an exact address", () => {
    expect(matchesSenderPattern("Billing@Example.com", "billing@example.com")).toBe(true);
    expect(matchesSenderPattern("billing@example.com", "other@example.com")).toBe(false);
  });

  it("matches the domain and its subdomains", () => {
    expect(matchesSenderPattern("example.com", "user@example.com")).toBe(true);
    expect(matchesSenderPattern("example.com", "user@mail.example.com")).toBe(true);
    expect(matchesSenderPattern("example.com", "user@notexample.com")).toBe(false);
  });

  it("does not match a lookalike suffix without a dot boundary", () => {
    expect(matchesSenderPattern("example.com", "user@example.com.evil")).toBe(false);
  });

  it("does not match an address pattern against another local part", () => {
    expect(matchesSenderPattern("ceo@example.com", "cfo@example.com")).toBe(false);
  });

  it("ignores invalid patterns", () => {
    expect(matchesSenderPattern("", "user@example.com")).toBe(false);
    expect(matchesSenderPattern("bad pattern", "user@example.com")).toBe(false);
  });

  it("does not throw on a malformed address", () => {
    expect(matchesSenderPattern("example.com", "not-an-address")).toBe(false);
  });

  it("is case insensitive on both sides", () => {
    expect(matchesSenderPattern("EXAMPLE.COM", "USER@Example.Com")).toBe(true);
  });
});

describe("findMatchingSenderPattern", () => {
  it("returns the first matching pattern in caller order", () => {
    const patterns = ["other.com", "example.com", "user@example.com"];
    expect(findMatchingSenderPattern(patterns, "user@example.com")).toBe("example.com");
  });

  it("returns null when nothing matches", () => {
    expect(findMatchingSenderPattern(["other.com"], "user@example.com")).toBeNull();
  });

  it("treats an empty list as no match", () => {
    expect(matchesAnySenderPattern([], "user@example.com")).toBe(false);
  });
});
