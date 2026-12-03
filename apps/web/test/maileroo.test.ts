import { beforeEach, describe, expect, it } from "vitest";
import { resetServerEnv } from "../lib/env";
import { verifyMailerooSignature } from "../lib/maileroo";

const SECRET = "test-webhook-secret-value";

function configure(): void {
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  process.env.MAIL_DOMAIN = "example.com";
  process.env.CLOUDFLARE_ACCOUNT_ID = "account";
  process.env.CLOUDFLARE_D1_DATABASE_ID = "database";
  process.env.CLOUDFLARE_D1_API_TOKEN = "token";
  process.env.R2_ACCESS_KEY_ID = "key";
  process.env.R2_SECRET_ACCESS_KEY = "secret";
  process.env.MAILEROO_API_KEY = "api";
  process.env.MAILEROO_WEBHOOK_SECRET = SECRET;
  process.env.MAILEROO_FROM_EMAIL = "noreply@example.com";
  resetServerEnv();
}

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("Maileroo webhook signatures", () => {
  beforeEach(configure);

  it("accepts a valid lowercase hex signature", async () => {
    const body = JSON.stringify({ event: "delivered" });
    expect(await verifyMailerooSignature(body, await sign(body))).toBe(true);
  });

  it("accepts the sha256= prefix and uppercase hex", async () => {
    const body = JSON.stringify({ event: "delivered" });
    const signature = await sign(body);
    expect(await verifyMailerooSignature(body, `sha256=${signature.toUpperCase()}`)).toBe(true);
  });

  it("rejects a modified body", async () => {
    const body = JSON.stringify({ event: "delivered" });
    const signature = await sign(body);
    expect(await verifyMailerooSignature(`${body} `, signature)).toBe(false);
  });

  it("rejects a missing or malformed signature", async () => {
    expect(await verifyMailerooSignature("{}", null)).toBe(false);
    expect(await verifyMailerooSignature("{}", "not-hex")).toBe(false);
    expect(await verifyMailerooSignature("{}", "0".repeat(63))).toBe(false);
  });
});
