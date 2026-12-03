/**
 * Sender allow/block patterns.
 *
 * A pattern is either a full address (`billing@example.com`) or a domain
 * (`example.com`). Domain patterns also match subdomains, which is what people
 * expect from a blocklist: blocking `example.com` blocks `mail.example.com`.
 *
 * The same rules must be used by the settings API that stores patterns and by
 * the inbound Worker that applies them, so normalisation lives here.
 */

import { isEmailAddress, normalizeEmail } from "./email";

export type SenderPatternKind = "address" | "domain";

export interface NormalizedSenderPattern {
  kind: SenderPatternKind;
  /** Address as-is lowered, or the bare domain. */
  value: string;
}

const DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Accepts the shapes a user may paste into the settings form:
 * `User@Example.com`, `@example.com`, `*@example.com`, `*.example.com`,
 * `<user@example.com>` and `example.com`.
 */
export function normalizeSenderPattern(input: string): NormalizedSenderPattern | null {
  if (typeof input !== "string") return null;

  let value = input.trim().toLowerCase();
  if (value.length === 0 || value.length > 320) return null;

  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (value.startsWith("*.")) value = value.slice(2);
  if (value.startsWith("*@")) value = value.slice(2);
  if (value.startsWith("@")) value = value.slice(1);
  value = value.trim();

  if (value.length === 0) return null;

  if (value.includes("@")) {
    return isEmailAddress(value) ? { kind: "address", value } : null;
  }

  return DOMAIN_RE.test(value) ? { kind: "domain", value } : null;
}

export function isSenderPattern(input: string): boolean {
  return normalizeSenderPattern(input) !== null;
}

/** Canonical form for storage; falls back to the trimmed, lowercased input. */
export function canonicalSenderPattern(input: string): string {
  return normalizeSenderPattern(input)?.value ?? normalizeEmail(input);
}

export function matchesSenderPattern(pattern: string, email: string): boolean {
  const normalized = normalizeSenderPattern(pattern);
  if (!normalized) return false;

  const address = normalizeEmail(email);
  const at = address.lastIndexOf("@");
  if (at < 1) return false;
  const domain = address.slice(at + 1);

  if (normalized.kind === "address") return address === normalized.value;
  return domain === normalized.value || domain.endsWith(`.${normalized.value}`);
}

/** Returns the first matching pattern, preserving the caller's ordering. */
export function findMatchingSenderPattern(
  patterns: readonly string[],
  email: string,
): string | null {
  for (const pattern of patterns) {
    if (matchesSenderPattern(pattern, email)) return pattern;
  }
  return null;
}

export function matchesAnySenderPattern(patterns: readonly string[], email: string): boolean {
  return findMatchingSenderPattern(patterns, email) !== null;
}
