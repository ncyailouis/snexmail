import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../lib/password";

describe("database password hashing", () => {
  it("round-trips a password", async () => {
    const hash = await hashPassword("SnexAdmin2026!");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword(hash, "SnexAdmin2026!")).toBe(true);
  });

  it("rejects the wrong password", async () => {
    const hash = await hashPassword("SnexAdmin2026!");
    expect(await verifyPassword(hash, "snexadmin2026!")).toBe(false);
    expect(await verifyPassword(hash, "SnexAdmin2026")).toBe(false);
    expect(await verifyPassword(hash, "")).toBe(false);
  });

  it("uses a fresh salt for every hash", async () => {
    const first = await hashPassword("same-password");
    const second = await hashPassword("same-password");
    expect(first).not.toBe(second);
    expect(await verifyPassword(first, "same-password")).toBe(true);
    expect(await verifyPassword(second, "same-password")).toBe(true);
  });

  it("refuses malformed or legacy hashes instead of throwing", async () => {
    expect(await verifyPassword("", "x")).toBe(false);
    expect(await verifyPassword("not-a-hash", "x")).toBe(false);
    // A Better Auth hash from the previous implementation must not verify.
    expect(await verifyPassword("abcd:efgh", "x")).toBe(false);
  });
});
