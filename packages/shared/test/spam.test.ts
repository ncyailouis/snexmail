import { describe, expect, it } from "vitest";
import type { AuthenticationResults } from "../src/auth-results";
import { EMPTY_AUTH_RESULTS } from "../src/auth-results";
import {
  countLinks,
  displayNameSpoof,
  extractLinkHosts,
  scoreMessage,
  type SpamInput,
} from "../src/spam";

const trustedPass: AuthenticationResults = {
  present: true,
  trusted: true,
  authservId: "mx.cloudflare.net",
  spf: "pass",
  dkim: "pass",
  dmarc: "pass",
  raw: "mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass",
};

const trustedFail: AuthenticationResults = {
  ...trustedPass,
  spf: "fail",
  dkim: "fail",
  dmarc: "fail",
};

function input(overrides: Partial<SpamInput> = {}): SpamInput {
  return {
    fromEmail: "jane@example.com",
    fromName: "Jane Doe",
    fromDomain: "example.com",
    subject: "Project update",
    text: "Here is the update for this week.",
    html: "<p>Here is the update for this week.</p>",
    auth: trustedPass,
    allowlisted: false,
    blocklisted: false,
    priorMessagesFromSender: 3,
    ...overrides,
  };
}

describe("scoreMessage", () => {
  it("scores a healthy authenticated message as clean", () => {
    const result = scoreMessage(input());
    expect(result.status).toBe("clean");
    expect(result.score).toBe(0);
    expect(result.reasons).toEqual(["No spam signals detected"]);
  });

  it("short-circuits the blocklist", () => {
    const result = scoreMessage(input({ blocklisted: true }));
    expect(result).toEqual({
      score: 100,
      status: "blocked",
      reasons: ["Sender is on the mailbox blocklist"],
    });
  });

  it("short-circuits the allowlist even when authentication fails", () => {
    const result = scoreMessage(input({ allowlisted: true, auth: trustedFail }));
    expect(result.status).toBe("allowed");
    expect(result.score).toBe(0);
  });

  it("flags failed authentication as spam", () => {
    const result = scoreMessage(input({ auth: trustedFail }));
    expect(result.status).toBe("spam");
    expect(result.reasons).toContain("SPF failed");
    expect(result.reasons).toContain("DKIM signature failed");
    expect(result.reasons).toContain("DMARC alignment failed");
  });

  it("treats a foreign Authentication-Results header as suspicious", () => {
    const result = scoreMessage(input({ auth: { ...trustedPass, trusted: false } }));
    expect(result.status).toBe("suspicious");
    expect(result.reasons).toContain("Authentication-Results was not issued by the receiving MX");
  });

  it("scores a message with no authentication header", () => {
    const result = scoreMessage(input({ auth: EMPTY_AUTH_RESULTS }));
    expect(result.score).toBeGreaterThan(0);
    expect(result.reasons).toContain("No Authentication-Results header present");
  });

  it("adds a signal for high-abuse TLDs", () => {
    const result = scoreMessage(input({ fromDomain: "example.top", fromEmail: "a@example.top" }));
    expect(result.reasons.some((reason) => reason.includes(".top"))).toBe(true);
  });

  it("adds a signal for the first message from a sender", () => {
    const result = scoreMessage(input({ priorMessagesFromSender: 0 }));
    expect(result.reasons).toContain("First message from this sender");
  });

  it("adds a signal for common phishing phrases", () => {
    const result = scoreMessage(
      input({ subject: "Urgent action required", text: "Verify your account and confirm your password." }),
    );
    expect(result.reasons.some((reason) => reason.includes("phishing phrase"))).toBe(true);
  });

  it("adds a signal for bare IP links", () => {
    const result = scoreMessage(input({ html: '<a href="http://203.0.113.7/login">Continue</a>' }));
    expect(result.reasons).toContain("Message links to a bare IP address");
  });

  it("adds a signal when anchor text hides a different host", () => {
    const result = scoreMessage(input({ html: '<a href="https://evil.example/login">paypal.com</a>' }));
    expect(result.reasons).toContain("Anchor text shows a different domain than the link target");
  });

  it("adds a signal for executable attachments", () => {
    const result = scoreMessage(input({ html: '<p>See attachment filename="invoice.exe"</p>' }));
    expect(result.reasons).toContain("Message advertises an executable attachment");
  });

  it("never exceeds the score ceiling", () => {
    const result = scoreMessage(
      input({
        auth: trustedFail,
        fromDomain: "example.top",
        fromEmail: "a@example.top",
        fromName: "paypal.com <a@example.top>",
        subject: "URGENT!!! WIN $$$ NOW",
        text: "Verify your account. Claim your prize. Wire transfer. Gift card.",
        html: '<a href="http://203.0.113.7/x">example.com</a>',
        priorMessagesFromSender: 0,
      }),
    );
    expect(result.score).toBeLessThanOrEqual(95);
    expect(result.status).toBe("spam");
  });
});

describe("displayNameSpoof", () => {
  it("detects a different domain embedded in the display name", () => {
    expect(displayNameSpoof("PayPal <billing@paypal.com>", "attacker@evil.example")).toBe(true);
  });

  it("allows the same domain", () => {
    expect(displayNameSpoof("billing@example.com", "support@example.com")).toBe(false);
  });

  it("ignores names without an embedded address", () => {
    expect(displayNameSpoof("Jane Doe", "jane@example.com")).toBe(false);
    expect(displayNameSpoof(null, "jane@example.com")).toBe(false);
  });
});

describe("link helpers", () => {
  it("counts anchors", () => {
    expect(countLinks('<a href="https://a.example">a</a><a href="https://b.example">b</a>')).toBe(2);
  });

  it("extracts unique hosts", () => {
    expect(
      extractLinkHosts(
        '<a href="https://A.example/x">a</a><a href="https://a.example/y">b</a><a href="mailto:x@y.example">c</a>',
      ),
    ).toEqual(["a.example"]);
  });
});
