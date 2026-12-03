import { TRUSTED_AUTHSERV_ID } from "./constants";

export type AuthResultValue =
  | "pass"
  | "fail"
  | "softfail"
  | "neutral"
  | "none"
  | "temperror"
  | "permerror"
  | "policy"
  | "unknown";

export interface AuthenticationResults {
  /** Whether an Authentication-Results header was present at all. */
  present: boolean;
  /**
   * True only when the first Authentication-Results field was added by
   * Cloudflare's receiving MX. Cloudflare's own documentation requires that
   * only the first field is considered and only if the authserv-id matches.
   */
  trusted: boolean;
  authservId: string | null;
  spf: AuthResultValue;
  dkim: AuthResultValue;
  dmarc: AuthResultValue;
  /** Raw value of the header we evaluated, stored for audit/explainability. */
  raw: string | null;
}

export const EMPTY_AUTH_RESULTS: AuthenticationResults = {
  present: false,
  trusted: false,
  authservId: null,
  spf: "unknown",
  dkim: "unknown",
  dmarc: "unknown",
  raw: null,
};

const KNOWN_RESULTS = new Set<string>([
  "pass",
  "fail",
  "softfail",
  "neutral",
  "none",
  "temperror",
  "permerror",
  "policy",
]);

function toResult(value: string): AuthResultValue {
  const normalized = value.toLowerCase();
  return (KNOWN_RESULTS.has(normalized) ? normalized : "unknown") as AuthResultValue;
}

/**
 * Split raw MIME header text into ordered header fields, unfolding continuation
 * lines (RFC 5322). Stops at the first blank line.
 *
 * Header order matters here: `message.headers.get()` joins repeated fields, so
 * the raw message is the only reliable source (per Cloudflare's docs).
 */
export function splitHeaderFields(rawHeaders: string): Array<[string, string]> {
  const normalized = rawHeaders.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const bodyStart = normalized.indexOf("\n\n");
  const headerBlock = bodyStart >= 0 ? normalized.slice(0, bodyStart) : normalized;
  const lines = headerBlock.split("\n");
  const fields: Array<[string, string]> = [];
  let current: [string, string] | null = null;

  for (const line of lines) {
    if (/^[ \t]/.test(line)) {
      if (current) current[1] += " " + line.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    if (current) fields.push(current);
    current = [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  }
  if (current) fields.push(current);
  return fields;
}

interface ParsedMethod {
  method: string;
  result: AuthResultValue;
  props: string;
}

function parseMethods(value: string): ParsedMethod[] {
  const methods: ParsedMethod[] = [];
  // Split on semicolons that are not inside quoted strings.
  const segments: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const char of value) {
    if (char === '"') inQuotes = !inQuotes;
    if (char === ";" && !inQuotes) {
      segments.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  segments.push(current);

  for (const segment of segments) {
    const trimmed = segment.trim();
    const match = /^([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*([a-zA-Z]+)(.*)$/.exec(trimmed);
    if (!match) continue;
    methods.push({
      method: (match[1] ?? "").toLowerCase(),
      result: toResult(match[2] ?? ""),
      props: match[3] ?? "",
    });
  }
  return methods;
}

function aggregate(values: AuthResultValue[]): AuthResultValue {
  if (values.length === 0) return "unknown";
  // A single failing signature must not hide another passing signature, but a
  // pass must not hide a failure either. Failures win; then the mild states.
  const priority: AuthResultValue[] = [
    "fail",
    "permerror",
    "temperror",
    "softfail",
    "policy",
    "neutral",
    "none",
    "pass",
  ];
  for (const candidate of priority) {
    if (values.includes(candidate)) return candidate;
  }
  return "unknown";
}

/**
 * Parse the Authentication-Results header added by Cloudflare.
 *
 * IMPORTANT: this function does not perform SPF/DKIM/DMARC verification. It
 * only reports results that a trusted receiving MTA already published. When
 * Cloudflare is not the receiving MX, or the header is missing/foreign, the
 * results are marked `trusted: false` and callers must not present them as
 * verified.
 */
export function parseAuthenticationResults(rawHeaders: string): AuthenticationResults {
  const fields = splitHeaderFields(rawHeaders);
  const first = fields.find(([name]) => name.toLowerCase() === "authentication-results");

  if (!first) return { ...EMPTY_AUTH_RESULTS };

  const value = first[1];
  const semi = value.indexOf(";");
  const authservIdRaw = (semi >= 0 ? value.slice(0, semi) : value).trim();
  const authservId = authservIdRaw.replace(/^["']|["']$/g, "").toLowerCase() || null;

  const trusted = authservId === TRUSTED_AUTHSERV_ID;
  const methods = parseMethods(semi >= 0 ? value.slice(semi + 1) : "");

  const spfValues: AuthResultValue[] = [];
  const dkimValues: AuthResultValue[] = [];
  const dmarcValues: AuthResultValue[] = [];

  for (const entry of methods) {
    if (entry.method === "spf") spfValues.push(entry.result);
    else if (entry.method === "dkim") dkimValues.push(entry.result);
    else if (entry.method === "dmarc") dmarcValues.push(entry.result);
  }

  return {
    present: true,
    trusted,
    authservId,
    spf: aggregate(spfValues),
    dkim: aggregate(dkimValues),
    dmarc: aggregate(dmarcValues),
    raw: value.slice(0, 2000),
  };
}

/** Safe-for-UI summary. Never claims verification when results are untrusted. */
export function describeAuthentication(
  results: AuthenticationResults | null | undefined,
): { available: boolean; trusted: boolean; spf: string; dkim: string; dmarc: string } {
  if (!results || !results.present) {
    return { available: false, trusted: false, spf: "unavailable", dkim: "unavailable", dmarc: "unavailable" };
  }
  if (!results.trusted) {
    return { available: true, trusted: false, spf: "unverified", dkim: "unverified", dmarc: "unverified" };
  }
  return {
    available: true,
    trusted: true,
    spf: results.spf,
    dkim: results.dkim,
    dmarc: results.dmarc,
  };
}
