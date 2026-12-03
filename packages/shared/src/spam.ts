/**
 * Deterministic, explainable spam scoring.
 *
 * This is intentionally *not* a trained classifier. It combines the signals
 * the inbound pipeline can actually observe (authentication results, sender
 * policy lists, structural traits of the message) into a bounded score with
 * human-readable reasons. Every decision is reproducible and testable.
 */

import type { AuthenticationResults } from "./auth-results";
import { SPAM_SUSPICIOUS_THRESHOLD, SPAM_SPAM_THRESHOLD } from "./constants";

export type SpamStatus = "clean" | "suspicious" | "spam" | "blocked" | "allowed";

export interface SpamInput {
  fromEmail: string;
  fromName: string | null;
  fromDomain: string;
  subject: string;
  text: string;
  html: string;
  auth: AuthenticationResults;
  /** Sender matched `allowed_senders` for this mailbox. */
  allowlisted: boolean;
  /** Sender matched `blocked_senders` for this mailbox. */
  blocklisted: boolean;
  /** How many messages this mailbox has previously received from the sender. */
  priorMessagesFromSender: number;
}

export interface SpamScore {
  score: number;
  status: SpamStatus;
  reasons: string[];
}

const SUSPICIOUS_TLDS = new Set([
  "zip",
  "mov",
  "top",
  "xyz",
  "click",
  "link",
  "work",
  "loan",
  "review",
  "country",
  "gq",
  "tk",
  "ml",
  "cf",
  "ga",
]);

const PHISHING_PHRASES = [
  "verify your account",
  "account has been suspended",
  "unusual sign-in",
  "confirm your password",
  "update your payment",
  "gift card",
  "wire transfer",
  "you have won",
  "claim your prize",
  "urgent action required",
  "click here immediately",
  "your mailbox is full",
];

const EXECUTABLE_EXTENSIONS = [
  ".exe",
  ".scr",
  ".pif",
  ".com",
  ".bat",
  ".cmd",
  ".js",
  ".jse",
  ".vbs",
  ".vbe",
  ".wsf",
  ".hta",
  ".jar",
  ".msi",
];

function countMatches(haystack: string, needles: readonly string[]): number {
  const lower = haystack.toLowerCase();
  return needles.reduce((total, needle) => (lower.includes(needle) ? total + 1 : total), 0);
}

export function countLinks(html: string): number {
  const matches = html.match(/<a\b[^>]*href\s*=/gi);
  return matches ? matches.length : 0;
}

export function extractLinkHosts(html: string): string[] {
  const hosts = new Set<string>();
  const re = /<a\b[^>]*href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const href = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (!/^https?:\/\//i.test(href)) continue;
    try {
      hosts.add(new URL(href).hostname.toLowerCase());
    } catch {
      // Ignore unparsable URLs.
    }
  }
  return [...hosts];
}

function uppercaseRatio(value: string): number {
  const letters = value.replace(/[^a-zA-Z]/g, "");
  if (letters.length < 8) return 0;
  const upper = letters.replace(/[^A-Z]/g, "").length;
  return upper / letters.length;
}

/**
 * A display name that contains a different email address than the envelope
 * sender ("PayPal <billing@evil.example>") is a classic spoof signal.
 */
export function displayNameSpoof(fromName: string | null, fromEmail: string): boolean {
  if (!fromName) return false;
  const embedded = /[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/i.exec(fromName);
  if (!embedded) return false;
  return (embedded[1] ?? "").toLowerCase() !== fromEmail.split("@")[1];
}

export function scoreMessage(input: SpamInput): SpamScore {
  const reasons: string[] = [];
  let score = 0;

  if (input.blocklisted) {
    return { score: 100, status: "blocked", reasons: ["Sender is on the mailbox blocklist"] };
  }

  if (input.allowlisted) {
    return { score: 0, status: "allowed", reasons: ["Sender is on the mailbox allowlist"] };
  }

  const { auth } = input;

  if (!auth.present) {
    score += 12;
    reasons.push("No Authentication-Results header present");
  } else if (!auth.trusted) {
    score += 25;
    reasons.push("Authentication-Results was not issued by the receiving MX");
  } else {
    if (auth.spf === "fail") {
      score += 25;
      reasons.push("SPF failed");
    } else if (auth.spf === "softfail") {
      score += 10;
      reasons.push("SPF soft-failed");
    } else if (auth.spf === "none") {
      score += 6;
      reasons.push("Sender domain publishes no SPF policy");
    } else if (auth.spf === "temperror" || auth.spf === "permerror") {
      score += 15;
      reasons.push(`SPF could not be evaluated (${auth.spf})`);
    }

    if (auth.dkim === "fail") {
      score += 20;
      reasons.push("DKIM signature failed");
    } else if (auth.dkim === "none") {
      score += 4;
      reasons.push("Message is not DKIM signed");
    } else if (auth.dkim === "temperror" || auth.dkim === "permerror") {
      score += 8;
      reasons.push(`DKIM could not be evaluated (${auth.dkim})`);
    }

    if (auth.dmarc === "fail") {
      score += 30;
      reasons.push("DMARC alignment failed");
    } else if (auth.dmarc === "none") {
      score += 5;
      reasons.push("Sender domain publishes no DMARC policy");
    }
  }

  const tld = input.fromDomain.split(".").pop() ?? "";
  if (SUSPICIOUS_TLDS.has(tld)) {
    score += 15;
    reasons.push(`Sender uses a high-abuse top level domain (.${tld})`);
  }

  if (input.priorMessagesFromSender === 0) {
    score += 4;
    reasons.push("First message from this sender");
  }

  const linkCount = countLinks(input.html);
  if (linkCount > 25) {
    score += 10;
    reasons.push(`Unusually high link count (${linkCount})`);
  }

  const hosts = extractLinkHosts(input.html);
  const anchorTexts = input.html.match(/<a\b[^>]*>([\s\S]{0,200}?)<\/a>/gi) ?? [];
  for (const anchor of anchorTexts) {
    const text = anchor.replace(/<[^>]+>/g, "").trim().toLowerCase();
    const url = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(anchor);
    const href = (url?.[2] ?? url?.[3] ?? url?.[4] ?? "").toLowerCase();
    if (!/^https?:\/\//.test(href)) continue;
    let host: string;
    try {
      host = new URL(href).hostname.toLowerCase();
    } catch {
      continue;
    }
    const keyword = /^(https?:\/\/)?(www\.)?([^/?#]+)/.exec(text)?.[3] ?? "";
    if (keyword.includes(".") && host && !keyword.endsWith(host) && !host.endsWith(keyword)) {
      score += 12;
      reasons.push("Anchor text shows a different domain than the link target");
      break;
    }
  }

  if (hosts.some((host) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host))) {
    score += 10;
    reasons.push("Message links to a bare IP address");
  }

  const phraseHits = countMatches(`${input.subject}\n${input.text}`, PHISHING_PHRASES);
  if (phraseHits > 0) {
    score += Math.min(24, phraseHits * 8);
    reasons.push(`Contains ${phraseHits} common phishing phrase(s)`);
  }

  if (uppercaseRatio(input.subject) > 0.6) {
    score += 8;
    reasons.push("Subject is mostly uppercase");
  }

  if (/[!$]{3,}/.test(input.subject)) {
    score += 6;
    reasons.push("Subject uses excessive punctuation");
  }

  const attachmentNames = input.html.match(/filename\s*=\s*"([^"]+)"/gi) ?? [];
  if (attachmentNames.some((name) => EXECUTABLE_EXTENSIONS.some((ext) => name.toLowerCase().includes(ext)))) {
    score += 25;
    reasons.push("Message advertises an executable attachment");
  }

  if (displayNameSpoof(input.fromName, input.fromEmail)) {
    score += 12;
    reasons.push("Display name contains a different domain than the sender");
  }

  score = Math.max(0, Math.min(95, Math.round(score)));
  const status: SpamStatus =
    score >= SPAM_SPAM_THRESHOLD
      ? "spam"
      : score >= SPAM_SUSPICIOUS_THRESHOLD
        ? "suspicious"
        : "clean";

  if (reasons.length === 0) reasons.push("No spam signals detected");
  return { score, status, reasons };
}
