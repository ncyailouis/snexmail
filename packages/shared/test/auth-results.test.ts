import { describe, expect, it } from "vitest";
import {
  describeAuthentication,
  EMPTY_AUTH_RESULTS,
  parseAuthenticationResults,
  splitHeaderFields,
} from "../src/auth-results";

const TRUSTED_HEADER =
  "Authentication-Results: mx.cloudflare.net; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com; dmarc=pass header.from=example.com";

describe("splitHeaderFields", () => {
  it("preserves order and unfolds continuation lines", () => {
    const fields = splitHeaderFields(
      ["From: a@example.com", "Authentication-Results: mx.cloudflare.net;", " spf=pass", "Subject: hello", "", "body"].join(
        "\n",
      ),
    );
    expect(fields).toEqual([
      ["From", "a@example.com"],
      ["Authentication-Results", "mx.cloudflare.net; spf=pass"],
      ["Subject", "hello"],
    ]);
  });

  it("ignores malformed header lines", () => {
    expect(splitHeaderFields("no colon here\nX-Test: 1")).toEqual([["X-Test", "1"]]);
  });
});

describe("parseAuthenticationResults", () => {
  it("returns the empty result when the header is missing", () => {
    expect(parseAuthenticationResults("From: a@example.com\r\n\r\nbody")).toEqual(EMPTY_AUTH_RESULTS);
  });

  it("trusts a Cloudflare-issued header", () => {
    const parsed = parseAuthenticationResults(`${TRUSTED_HEADER}\r\n\r\nbody`);
    expect(parsed.present).toBe(true);
    expect(parsed.trusted).toBe(true);
    expect(parsed.authservId).toBe("mx.cloudflare.net");
    expect(parsed.spf).toBe("pass");
    expect(parsed.dkim).toBe("pass");
    expect(parsed.dmarc).toBe("pass");
  });

  it("does not trust a foreign authserv-id", () => {
    const parsed = parseAuthenticationResults(
      "Authentication-Results: mx.evil.example; spf=pass; dkim=pass; dmarc=pass\r\n\r\nbody",
    );
    expect(parsed.present).toBe(true);
    expect(parsed.trusted).toBe(false);
    expect(parsed.authservId).toBe("mx.evil.example");
  });

  it("only evaluates the first Authentication-Results field", () => {
    const raw = [
      "Authentication-Results: mx.evil.example; spf=pass; dkim=pass; dmarc=pass",
      TRUSTED_HEADER,
      "",
      "body",
    ].join("\r\n");
    const parsed = parseAuthenticationResults(raw);
    expect(parsed.trusted).toBe(false);
    expect(parsed.authservId).toBe("mx.evil.example");
  });

  it("strips quotes around the authserv-id", () => {
    const parsed = parseAuthenticationResults(
      'Authentication-Results: "MX.Cloudflare.NET"; spf=pass\r\n\r\nbody',
    );
    expect(parsed.trusted).toBe(true);
  });

  it("aggregates multiple signatures, with failures winning", () => {
    const parsed = parseAuthenticationResults(
      "Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.com; dkim=fail header.d=other.example\r\n\r\n",
    );
    expect(parsed.dkim).toBe("fail");
  });

  it("normalises unknown result values to unknown", () => {
    const parsed = parseAuthenticationResults(
      "Authentication-Results: mx.cloudflare.net; spf=weird; dkim=pass\r\n\r\n",
    );
    expect(parsed.spf).toBe("unknown");
  });

  it("reports untrusted results without claiming verification", () => {
    const summary = describeAuthentication(
      parseAuthenticationResults("Authentication-Results: mx.evil.example; spf=pass\r\n\r\n"),
    );
    expect(summary).toEqual({
      available: true,
      trusted: false,
      spf: "unverified",
      dkim: "unverified",
      dmarc: "unverified",
    });
  });

  it("reports missing results as unavailable", () => {
    expect(describeAuthentication(null)).toEqual({
      available: false,
      trusted: false,
      spf: "unavailable",
      dkim: "unavailable",
      dmarc: "unavailable",
    });
  });
});
