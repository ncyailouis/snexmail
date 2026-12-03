import { splitHeaderFields } from "@mail/shared";

/**
 * Raw-message helpers.
 *
 * `ForwardableEmailMessage.raw` is single-use, so every consumer (size check,
 * header inspection, MIME parse, R2 upload) must work from the single buffer
 * produced here.
 */

/** Decoded header block used for Authentication-Results and Message-ID. */
const HEADER_DECODE_LIMIT = 256 * 1024;

export interface RawReadResult {
  bytes: Uint8Array;
  /** True when the message exceeded the configured limit and was truncated. */
  tooLarge: boolean;
}

/**
 * Reads a stream while enforcing a hard byte ceiling.
 *
 * The stream is cancelled the moment the limit is crossed instead of buffering
 * an oversized message. Cloudflare caps inbound mail at 25 MiB, but the Worker
 * must not rely on that when it runs locally or behind a different MX.
 */
export async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  limitBytes: number,
): Promise<RawReadResult> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel("message exceeds size limit").catch(() => undefined);
        return { bytes: new Uint8Array(0), tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 1) {
    const only = chunks[0];
    if (only) return { bytes: only, tooLarge: false };
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, tooLarge: false };
}

/**
 * Decodes the RFC 5322 header section (everything before the first blank line)
 * to text. The limit protects against a message whose first blank line is
 * thousands of bytes in; a truncated block is still good enough to read the
 * headers Cloudflare prepends.
 */
export function extractHeaderBlockText(bytes: Uint8Array): string {
  const window = bytes.subarray(0, Math.min(bytes.byteLength, HEADER_DECODE_LIMIT));
  const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(window);

  const crlf = text.indexOf("\r\n\r\n");
  const lf = text.indexOf("\n\n");
  let end: number;
  if (crlf >= 0 && lf >= 0) end = Math.min(crlf, lf);
  else end = crlf >= 0 ? crlf : lf;

  return end >= 0 ? text.slice(0, end) : text;
}

/** First value of a header, case-insensitively; duplicates are ignored. */
export function firstHeaderValue(headerBlock: string, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const [field, value] of splitHeaderFields(headerBlock)) {
    if (field.toLowerCase() === wanted) return value;
  }
  return null;
}
