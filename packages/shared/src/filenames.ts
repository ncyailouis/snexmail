/**
 * Display-safe attachment filenames.
 *
 * The result is only ever shown to a user or placed in a `Content-Disposition`
 * header. It is never used to build a storage key: R2 keys are derived from
 * generated ids so a crafted filename cannot traverse paths.
 */
export function sanitizeFilename(input: string): string {
  const basename = input.split(/[/\\]/).pop() ?? "";
  const cleaned = basename
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/["<>|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");

  if (cleaned.length === 0) return "attachment";
  return cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned;
}
