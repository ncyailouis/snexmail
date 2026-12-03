/**
 * UTF-8-safe text truncation.
 *
 * D1 rows are bounded, so a large HTML body must be cut before it is stored.
 * The cut never splits a multi-byte code point.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false });

export function truncateUtf8(
  value: string,
  maxBytes: number,
): { value: string; truncated: boolean } {
  if (maxBytes <= 0) return { value: "", truncated: value.length > 0 };

  const bytes = encoder.encode(value);
  if (bytes.byteLength <= maxBytes) return { value, truncated: false };

  let text = decoder.decode(bytes.subarray(0, maxBytes));
  // A cut multi-byte sequence decodes to U+FFFD at the very end.
  if (text.endsWith("\uFFFD")) text = text.slice(0, -1);
  let guard = 0;
  while (text.length > 0 && encoder.encode(text).byteLength > maxBytes && guard < 4) {
    text = text.slice(0, -1);
    guard += 1;
  }
  return { value: text, truncated: true };
}
