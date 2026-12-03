import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_TOTAL_ATTACHMENT_BYTES,
  formatAddress,
  normalizeMessageId,
  sanitizeFilename,
  truncateUtf8,
  type ParsedAddress,
} from "@mail/shared";

export { sanitizeFilename, truncateUtf8 };

/* -------------------------------------------------------------------------- */
/* Text helpers                                                               */
/* -------------------------------------------------------------------------- */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (match, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1]?.toLowerCase() === "x";
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/**
 * Converts an HTML body to readable plain text. This is only used for the list
 * snippet and the text fallback — the HTML body itself is sanitised at render
 * time, never here.
 */
export function htmlToText(html: string): string {
  if (html.length === 0) return "";

  const withoutHead = html
    .replace(/<(head|style|script|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  const withBreaks = withoutHead.replace(
    /<br\s*\/?>|<\/(p|div|section|article|tr|li|h[1-6]|blockquote|table|ul|ol)\s*>/gi,
    "\n",
  );

  const text = decodeEntities(withBreaks.replace(/<[^>]*>/g, " "));
  return normalizeWhitespace(text);
}

/** Collapses runs of spaces and more than one blank line. */
export function normalizeWhitespace(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const SNIPPET_LENGTH = 200;

/** First line(s) of the body, reduced to a single line for the message list. */
export function buildSnippet(text: string, html: string, length = SNIPPET_LENGTH): string {
  const source = text.trim().length > 0 ? text : htmlToText(html);
  const flat = source.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return "";
  if (flat.length <= length) return flat;
  return `${flat.slice(0, length - 1).trimEnd()}…`;
}

/** `Name <a@b>, c@d` truncated for the `to_summary` column. */
export function formatAddressList(list: readonly ParsedAddress[], maxLength = 500): string {
  if (list.length === 0) return "";
  const joined = list.map((entry) => formatAddress(entry)).join(", ");
  return joined.length <= maxLength ? joined : `${joined.slice(0, maxLength - 1)}…`;
}

/** Threads on the first References entry, then In-Reply-To, then Message-ID. */
export function deriveThreadId(input: {
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
}): string | null {
  if (input.references) {
    const first = /<[^<>]+>/.exec(input.references);
    const normalized = normalizeMessageId(first ? first[0] : input.references.split(/\s+/)[0]);
    if (normalized) return normalized;
  }
  return input.inReplyTo ?? input.messageId ?? null;
}

/* -------------------------------------------------------------------------- */
/* Attachments                                                                */
/* -------------------------------------------------------------------------- */

export interface AttachmentCandidate {
  filename: string;
  contentType: string;
  contentId: string | null;
  isInline: boolean;
  bytes: Uint8Array;
}

export type AttachmentSkipReason =
  | "empty"
  | "too-large"
  | "count-limit"
  | "total-size-limit";

export interface AttachmentSelection {
  accepted: AttachmentCandidate[];
  skipped: Array<{ filename: string; reason: AttachmentSkipReason }>;
}

/**
 * Applies the storage budget *before* anything is written to R2 so a single
 * message cannot exhaust the request's CPU or storage budget. Skipped parts are
 * reported to the caller, which records them in the audit log; they are never
 * silently dropped without a trace.
 */
export function selectAttachments(candidates: readonly AttachmentCandidate[]): AttachmentSelection {
  const accepted: AttachmentCandidate[] = [];
  const skipped: AttachmentSelection["skipped"] = [];
  let totalBytes = 0;

  for (const candidate of candidates) {
    const size = candidate.bytes.byteLength;

    if (size === 0) {
      skipped.push({ filename: candidate.filename, reason: "empty" });
      continue;
    }
    if (accepted.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      skipped.push({ filename: candidate.filename, reason: "count-limit" });
      continue;
    }
    if (size > MAX_ATTACHMENT_BYTES) {
      skipped.push({ filename: candidate.filename, reason: "too-large" });
      continue;
    }
    if (totalBytes + size > MAX_TOTAL_ATTACHMENT_BYTES) {
      skipped.push({ filename: candidate.filename, reason: "total-size-limit" });
      continue;
    }

    totalBytes += size;
    accepted.push(candidate);
  }

  return { accepted, skipped };
}

/** SHA-256 of the stored bytes, used to detect duplicate/rewritten parts. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
