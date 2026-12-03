/**
 * HTML policy for untrusted email bodies.
 *
 * Two independent layers protect the UI:
 *
 *  1. `sanitizeHtml` — allowlist-based rewriting performed before the markup is
 *     ever placed in a document. Unknown elements are unwrapped, dangerous
 *     elements are removed with their contents, attributes are filtered, URLs
 *     are scheme-checked and inline CSS is reduced to a safe property set.
 *  2. `buildMessageDocument` — the result is served inside a sandboxed iframe
 *     (no `allow-scripts`, no `allow-same-origin`) with a restrictive CSP meta
 *     tag, so even a sanitizer bypass cannot execute script, submit a form or
 *     read the parent document.
 *
 * Remote images are never loaded until the user explicitly asks for them.
 */

export interface SanitizeOptions {
  /** When false (default) remote images are replaced with a placeholder. */
  allowRemoteImages?: boolean;
  /** Maximum input length; longer messages are truncated. */
  maxLength?: number;
}

export interface SanitizeResult {
  html: string;
  /** Remote image URLs that were blocked, in document order. */
  blockedImages: string[];
  truncated: boolean;
}

const ALLOWED_TAGS = new Set([
  "a",
  "abbr",
  "address",
  "article",
  "aside",
  "b",
  "bdi",
  "bdo",
  "big",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "main",
  "mark",
  "nav",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "samp",
  "section",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "tt",
  "u",
  "ul",
  "var",
  "wbr",
]);

/** Elements removed together with everything inside them. */
const DROP_WITH_CONTENT = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "select",
  "option",
  "textarea",
  "noscript",
  "template",
  "svg",
  "math",
  "link",
  "meta",
  "base",
  "audio",
  "video",
  "source",
  "track",
  "canvas",
  "dialog",
  "slot",
  "portal",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "wbr", "col"]);

const GLOBAL_ATTRS = new Set(["style", "title", "dir", "lang", "align", "valign", "bgcolor", "width", "height"]);

const TAG_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title", "name"]),
  img: new Set(["src", "alt", "width", "height", "title", "border"]),
  td: new Set(["colspan", "rowspan", "align", "valign", "width", "height", "bgcolor"]),
  th: new Set(["colspan", "rowspan", "align", "valign", "width", "height", "bgcolor", "scope"]),
  table: new Set(["cellpadding", "cellspacing", "border", "align", "width", "bgcolor"]),
  col: new Set(["span", "width"]),
  colgroup: new Set(["span", "width"]),
  font: new Set(["color", "face", "size"]),
  time: new Set(["datetime"]),
  ol: new Set(["start", "type"]),
  ul: new Set(["type"]),
};

const ALLOWED_CSS_PROPERTIES = new Set([
  "background-color",
  "border",
  "border-bottom",
  "border-bottom-color",
  "border-bottom-style",
  "border-bottom-width",
  "border-collapse",
  "border-color",
  "border-left",
  "border-left-color",
  "border-left-style",
  "border-left-width",
  "border-radius",
  "border-right",
  "border-right-color",
  "border-right-style",
  "border-right-width",
  "border-spacing",
  "border-style",
  "border-top",
  "border-top-color",
  "border-top-style",
  "border-top-width",
  "border-width",
  "color",
  "direction",
  "display",
  "float",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "height",
  "letter-spacing",
  "line-height",
  "margin",
  "margin-bottom",
  "margin-left",
  "margin-right",
  "margin-top",
  "max-height",
  "max-width",
  "min-height",
  "min-width",
  "opacity",
  "overflow",
  "padding",
  "padding-bottom",
  "padding-left",
  "padding-right",
  "padding-top",
  "text-align",
  "text-decoration",
  "text-indent",
  "text-transform",
  "vertical-align",
  "white-space",
  "width",
  "word-break",
  "word-wrap",
  "overflow-wrap",
]);

const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif|bmp);base64,[a-z0-9+/=\s]+$/i;
const SAFE_URL = /^(https?:|mailto:|cid:|tel:)/i;
const SAFE_IMG_URL = /^(https?:|cid:)/i;

/**
 * Inline SVG placeholder used when a remote image is blocked. Exported so the
 * inbound Worker can reuse the exact same image when it cannot resolve a
 * `cid:` reference.
 */
export const BLOCKED_IMAGE_PLACEHOLDER =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>',
  );

const DANGEROUS_CSS = /(url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:|-moz-binding|\\|<\/?\w)/i;

const MAX_DEFAULT_LENGTH = 2 * 1024 * 1024;

function escapeText(value: string): string {
  return value
    .replace(/&(?!(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, "");
}

/** Find the `>` that terminates a tag while ignoring quoted attribute values. */
function findTagEnd(input: string, start: number): number {
  let quote: string | null = null;
  for (let index = start + 1; index < input.length; index += 1) {
    const char = input[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") return index;
  }
  return -1;
}

function sanitizeStyle(value: string): string {
  const safe: string[] = [];
  for (const declaration of value.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator <= 0) continue;
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const rawValue = declaration.slice(separator + 1).trim();
    if (!ALLOWED_CSS_PROPERTIES.has(property)) continue;
    if (rawValue.length === 0 || rawValue.length > 200) continue;
    if (DANGEROUS_CSS.test(rawValue)) continue;
    if (/[<>]/.test(rawValue)) continue;
    safe.push(`${property}: ${rawValue}`);
  }
  return safe.join("; ");
}

function isSafeLinkUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  // eslint-disable-next-line no-control-regex -- reject control characters in URLs
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (!SAFE_URL.test(trimmed)) return false;
  // Reject protocol confusion such as "https://example.com@evil.example".
  if (/^https?:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      if (parsed.username || parsed.password) return false;
      return true;
    } catch {
      return false;
    }
  }
  if (/^mailto:/i.test(trimmed)) return true;
  if (/^tel:/i.test(trimmed)) return /^[+0-9().\-\s]+$/.test(trimmed.slice(4));
  if (/^cid:/i.test(trimmed)) return true;
  return false;
}

function isSafeImageUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  // eslint-disable-next-line no-control-regex -- reject control characters in URLs
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (SAFE_IMG_URL.test(trimmed)) {
    if (/^cid:/i.test(trimmed)) return true;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }
  return SAFE_DATA_IMAGE.test(trimmed);
}

function sanitizeAttributes(
  tag: string,
  attrSource: string,
  options: Required<SanitizeOptions>,
  blockedImages: string[],
): string {
  const allowed = TAG_ATTRS[tag];
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  let match: RegExpExecArray | null;
  while ((match = re.exec(attrSource)) !== null) {
    const name = (match[1] ?? "").toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";

    if (name.startsWith("on")) continue;
    if (seen.has(name)) continue;
    if (!GLOBAL_ATTRS.has(name) && !allowed?.has(name)) continue;

    if (name === "style") {
      const style = sanitizeStyle(value);
      if (style.length > 0) {
        out.push(`style="${escapeAttribute(style)}"`);
        seen.add(name);
      }
      continue;
    }

    if (name === "href") {
      if (!isSafeLinkUrl(value)) continue;
      out.push(`href="${escapeAttribute(value.trim())}"`);
      seen.add(name);
      continue;
    }

    if (name === "src") {
      if (tag !== "img") continue;
      const trimmed = value.trim();
      if (!isSafeImageUrl(trimmed)) continue;
      const isRemote = /^https?:/i.test(trimmed);
      if (isRemote && !options.allowRemoteImages) {
        blockedImages.push(trimmed);
        out.push(`src="${BLOCKED_IMAGE_PLACEHOLDER}"`);
        out.push(`data-blocked-src="${escapeAttribute(trimmed)}"`);
        out.push(`data-blocked-image="true"`);
        seen.add(name);
        continue;
      }
      out.push(`src="${escapeAttribute(trimmed)}"`);
      seen.add(name);
      continue;
    }

    if (name === "width" || name === "height" || name === "colspan" || name === "rowspan" || name === "span" || name === "border" || name === "cellpadding" || name === "cellspacing") {
      if (!/^\d{1,4}%?$/.test(value.trim())) continue;
      out.push(`${name}="${escapeAttribute(value.trim())}"`);
      seen.add(name);
      continue;
    }

    if (name === "bgcolor" || name === "color") {
      if (!/^#?[a-z0-9]{3,20}$/i.test(value.trim())) continue;
      out.push(`${name}="${escapeAttribute(value.trim())}"`);
      seen.add(name);
      continue;
    }

    if (name === "align" || name === "valign" || name === "dir") {
      if (!/^(left|right|center|justify|top|middle|bottom|baseline|ltr|rtl)$/i.test(value.trim())) continue;
      out.push(`${name}="${escapeAttribute(value.trim())}"`);
      seen.add(name);
      continue;
    }

    if (name === "target" || name === "rel" || name === "data-blocked-src" || name === "data-blocked-image") continue;

    out.push(`${name}="${escapeAttribute(value)}"`);
    seen.add(name);
  }

  if (tag === "a" && seen.has("href")) {
    out.push('target="_blank"', 'rel="nofollow noopener noreferrer"');
  }

  return out.length > 0 ? " " + out.join(" ") : "";
}

/**
 * Rewrite untrusted HTML into a safe subset. Never throws: malformed markup is
 * escaped rather than propagated.
 */
export function sanitizeHtml(input: string, options: SanitizeOptions = {}): SanitizeResult {
  const resolved: Required<SanitizeOptions> = {
    allowRemoteImages: options.allowRemoteImages ?? false,
    maxLength: options.maxLength ?? MAX_DEFAULT_LENGTH,
  };

  const source = typeof input === "string" ? input : "";
  const truncated = source.length > resolved.maxLength;
  const value = truncated ? source.slice(0, resolved.maxLength) : source;

  const blockedImages: string[] = [];
  const stack: string[] = [];
  let out = "";
  let index = 0;

  const closeTo = (tag: string) => {
    const position = stack.lastIndexOf(tag);
    if (position < 0) return;
    for (let cursor = stack.length - 1; cursor >= position; cursor -= 1) {
      out += `</${stack[cursor]}>`;
      stack.pop();
    }
  };

  while (index < value.length) {
    const lt = value.indexOf("<", index);
    if (lt < 0) {
      out += escapeText(value.slice(index));
      break;
    }
    if (lt > index) out += escapeText(value.slice(index, lt));

    // A bare "<" that cannot start a tag (for example "5 < 6") is text, not
    // markup. Escaping it keeps the message readable instead of swallowing it.
    const next = value[lt + 1] ?? "";
    if (!/[a-zA-Z/!?]/.test(next)) {
      out += "&lt;";
      index = lt + 1;
      continue;
    }

    if (value.startsWith("<!--", lt)) {
      const end = value.indexOf("-->", lt + 4);
      index = end < 0 ? value.length : end + 3;
      continue;
    }
    if (value.startsWith("<!", lt) || value.startsWith("<?", lt)) {
      const end = value.indexOf(">", lt);
      index = end < 0 ? value.length : end + 1;
      continue;
    }

    const gt = findTagEnd(value, lt);
    if (gt < 0) {
      out += escapeText(value.slice(lt));
      break;
    }

    const raw = value.slice(lt + 1, gt);
    index = gt + 1;

    const closing = raw.startsWith("/");
    const body = raw.replace(/^\//, "").replace(/\/\s*$/, "").trim();
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/.exec(body);
    if (!nameMatch) continue;

    const tag = (nameMatch[1] ?? "").toLowerCase();
    const rest = nameMatch[2] ?? "";

    if (DROP_WITH_CONTENT.has(tag)) {
      if (!closing) {
        const closeRe = new RegExp(`</\\s*${tag}\\s*>`, "i");
        const remaining = value.slice(index);
        const found = closeRe.exec(remaining);
        index = found ? index + found.index + found[0].length : value.length;
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) continue;

    if (closing) {
      closeTo(tag);
      continue;
    }

    const attributes = sanitizeAttributes(tag, rest, resolved, blockedImages);
    out += `<${tag}${attributes}>`;

    if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(raw)) {
      stack.push(tag);
    }
  }

  while (stack.length > 0) out += `</${stack.pop()}>`;

  return { html: out, blockedImages, truncated };
}

/**
 * Full document placed in the iframe. The CSP meta tag is a second line of
 * defence behind the `sandbox` attribute on the frame itself.
 */
export function buildMessageDocument(input: {
  html: string;
  allowRemoteImages?: boolean;
  dark?: boolean;
}): string {
  const sanitized = sanitizeHtml(input.html, {
    allowRemoteImages: input.allowRemoteImages ?? false,
  });

  const imgSrc = input.allowRemoteImages
    ? "img-src data: cid: blob: https: http:;"
    : "img-src data: cid:;";

  const csp = `default-src 'none'; ${imgSrc} style-src 'unsafe-inline'; font-src data:; media-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none';`;

  const foreground = input.dark ? "#e5e7eb" : "#111827";
  const background = input.dark ? "#0b1220" : "#ffffff";
  const link = input.dark ? "#93c5fd" : "#1d4ed8";
  const border = input.dark ? "#334155" : "#e5e7eb";

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="${input.dark ? "dark" : "light"}">
<style>
  html,body{margin:0;padding:0;background:${background};color:${foreground};}
  body{padding:20px;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;overflow-wrap:break-word;}
  a{color:${link};text-decoration:underline;}
  img{max-width:100% !important;height:auto !important;}
  img[data-blocked-image="true"]{display:inline-block;width:16px;height:16px;opacity:.6;border:1px dashed ${border};padding:2px;}
  table{max-width:100%;border-collapse:collapse;}
  td,th{padding:4px;}
  pre{white-space:pre-wrap;overflow-x:auto;background:${input.dark ? "#111827" : "#f8fafc"};padding:12px;border-radius:6px;}
  blockquote{margin:0 0 0 12px;padding-left:12px;border-left:3px solid ${border};color:${input.dark ? "#94a3b8" : "#475569"};}
  *{max-width:100%;}
</style>
</head>
<body>${sanitized.html}</body>
</html>`;
}
