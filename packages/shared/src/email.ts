/**
 * Email address helpers shared by the web app, the inbound worker and tests.
 *
 * These are deliberately conservative: the goal is to reject clearly invalid
 * or header-injection-prone input, not to implement full RFC 5322 parsing.
 */

const MAX_ADDRESS_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;

/**
 * Local part: dot-atom characters. Domain: labels separated by dots with at
 * least one dot in the domain and a 2+ character TLD-ish suffix.
 */
const ADDRESS_RE =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

export function isEmailAddress(input: string): boolean {
  if (typeof input !== "string") return false;
  const value = input.trim();
  if (value.length === 0 || value.length > MAX_ADDRESS_LENGTH) return false;
  // Reject control characters and any header-injection attempt before regex.
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\u0000-\u001f\u007f\s]/.test(value)) return false;
  const at = value.lastIndexOf("@");
  if (at <= 0) return false;
  if (at > MAX_LOCAL_PART_LENGTH) return false;
  return ADDRESS_RE.test(value.toLowerCase());
}

export function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : normalizeEmail(email.slice(at + 1));
}

export function localPartOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0 ? normalizeEmail(email) : normalizeEmail(email.slice(0, at));
}

export function isSameDomain(a: string, b: string): boolean {
  const da = domainOf(a);
  const db = domainOf(b);
  return da.length > 0 && da === db;
}

export interface ParsedAddress {
  name: string | null;
  email: string;
}

/** Strip surrounding quotes from a display name and unescape simple sequences. */
function cleanDisplayName(raw: string): string | null {
  let value = raw.trim();
  if (value.length === 0) return null;
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    value = value
      .slice(1, -1)
      .replace(/\\(["\\])/g, "$1")
      .trim();
  }
  return value.length > 0 ? value : null;
}

/**
 * Split a comma separated address list while respecting quoted display names
 * and angle brackets: `"Doe, Jane" <jane@example.com>, bob@example.com`.
 */
export function splitAddressList(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let inAngle = false;
  let escaped = false;

  for (const char of input) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\" && inQuotes) {
      current += char;
      escaped = true;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }
    if (char === "<") inAngle = true;
    if (char === ">") inAngle = false;
    if (char === "," && !inQuotes && !inAngle) {
      if (current.trim().length > 0) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
}

/** Parse a single `Name <addr>` / `addr` / `<addr>` token. */
export function parseAddress(input: string): ParsedAddress | null {
  const value = input.trim();
  if (value.length === 0) return null;

  const angleMatch = /^(.*?)<([^<>]+)>$/.exec(value);
  if (angleMatch) {
    const name = cleanDisplayName(angleMatch[1] ?? "");
    const email = normalizeEmail(angleMatch[2] ?? "");
    if (!isEmailAddress(email)) return null;
    return { name, email };
  }

  const email = normalizeEmail(value);
  if (!isEmailAddress(email)) return null;
  return { name: null, email };
}

/** Parse a comma separated list, dropping entries that are not valid addresses. */
export function parseAddressList(input: string): ParsedAddress[] {
  const seen = new Set<string>();
  const result: ParsedAddress[] = [];
  for (const token of splitAddressList(input)) {
    const parsed = parseAddress(token);
    if (!parsed) continue;
    if (seen.has(parsed.email)) continue;
    seen.add(parsed.email);
    result.push(parsed);
  }
  return result;
}

/** Returns the invalid tokens from a list so the API can report them. */
export function findInvalidAddresses(input: string): string[] {
  return splitAddressList(input).filter((token) => parseAddress(token) === null);
}

export function formatAddress(address: ParsedAddress): string {
  if (!address.name) return address.email;
  const needsQuotes = /[",;:<>@\\]/.test(address.name);
  const name = needsQuotes ? `"${address.name.replace(/["\\]/g, "\\$&")}"` : address.name;
  return `${name} <${address.email}>`;
}

/**
 * Envelope senders may be the null reverse-path `<>` (used by bounces).
 * Return null in that case.
 */
export function normalizeEnvelopeSender(input: string | null | undefined): string | null {
  if (!input) return null;
  const value = input.trim();
  if (value === "<>" || value === "") return null;
  const parsed = parseAddress(value);
  return parsed ? parsed.email : normalizeEmail(value);
}

/** Message-ID values arrive as `<id@host>`; normalise for de-duplication. */
export function normalizeMessageId(input: string | null | undefined): string | null {
  if (!input) return null;
  let value = input.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);
  value = value.trim().toLowerCase();
  if (value.length === 0 || value.length > 998) return null;
  return value;
}

/** Only used for display, never for authorization. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  if (!domain) return email;
  const visible = local.slice(0, 1);
  return `${visible}${"*".repeat(Math.max(1, Math.min(6, local.length - 1)))}@${domain}`;
}

/** Role addresses that a fresh mailbox may want to reserve. */
export const RESERVED_ROLE_ADDRESSES = new Set([
  "postmaster",
  "abuse",
  "hostmaster",
  "webmaster",
  "mailer-daemon",
]);
