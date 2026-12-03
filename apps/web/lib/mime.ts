import type { ParsedAddress } from "@mail/shared";

/**
 * Minimal RFC 5322 MIME writer for the copy of a sent message that is stored in
 * R2. It is not used to deliver mail (Maileroo does that); it exists so the Sent
 * folder can offer an "download original" action and so the archive is
 * self-contained.
 */

export interface MimeInput {
  from: ParsedAddress;
  to: ParsedAddress[];
  cc: ParsedAddress[];
  subject: string;
  text: string;
  html: string | null;
  messageId: string;
  date: Date;
  attachments: Array<{ filename: string; contentType: string; contentBase64: string }>;
}

const encoder = new TextEncoder();

function wrapBase64(value: string): string {
  return value.replace(/.{1,76}/g, (line) => `${line}\r\n`).trimEnd();
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function encodeHeaderValue(value: string): string {
  // Header injection is impossible after this point: CR/LF are removed.
  const singleLine = value.replace(/[\r\n]+/g, " ").trim();
  if (/^[\x20-\x7e]*$/.test(singleLine)) return singleLine;
  return `=?UTF-8?B?${toBase64(encoder.encode(singleLine))}?=`;
}

function formatMailbox(address: ParsedAddress): string {
  const email = address.email;
  if (!address.name) return email;
  const name = address.name.replace(/[\r\n]+/g, " ").trim();
  if (!name) return email;
  const encoded = encodeHeaderValue(name);
  return encoded.includes("=?") ? `${encoded} <${email}>` : `"${encoded.replace(/["\\]/g, "\\$&")}" <${email}>`;
}

function formatList(list: ParsedAddress[]): string {
  return list.map(formatMailbox).join(", ");
}

function textPart(contentType: string, content: string): string {
  const encoded = toBase64(encoder.encode(content));
  return [
    `Content-Type: ${contentType}; charset="utf-8"`,
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(encoded),
  ].join("\r\n");
}

export function buildRawMime(input: MimeInput): Uint8Array {
  const boundary = `snexmail-${input.messageId.replace(/[^a-z0-9]/gi, "").slice(0, 24) || "message"}`;

  const headers = [
    `From: ${formatMailbox(input.from)}`,
    `To: ${formatList(input.to)}`,
  ];
  if (input.cc.length > 0) headers.push(`Cc: ${formatList(input.cc)}`);
  headers.push(
    `Subject: ${encodeHeaderValue(input.subject)}`,
    `Date: ${input.date.toUTCString()}`,
    `Message-ID: <${input.messageId}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "X-Mailer: SNexMail",
  );

  const parts: string[] = [];

  if (input.html) {
    const altBoundary = `${boundary}-alt`;
    const alternative = [
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      "",
      `--${altBoundary}`,
      textPart("text/plain", input.text),
      `--${altBoundary}`,
      textPart("text/html", input.html),
      `--${altBoundary}--`,
    ].join("\r\n");
    parts.push(`--${boundary}\r\n${alternative}`);
  } else {
    parts.push(`--${boundary}\r\n${textPart("text/plain", input.text)}`);
  }

  for (const attachment of input.attachments) {
    const safeName = attachment.filename.replace(/[\r\n"]/g, "_");
    parts.push(
      [
        `--${boundary}`,
        `Content-Type: ${attachment.contentType}; name="${safeName}"`,
        "Content-Transfer-Encoding: base64",
        `Content-Disposition: attachment; filename="${safeName}"`,
        "",
        wrapBase64(attachment.contentBase64),
      ].join("\r\n"),
    );
  }

  const body = `${parts.join("\r\n")}\r\n--${boundary}--\r\n`;
  return encoder.encode(`${headers.join("\r\n")}\r\n\r\n${body}`);
}

/** Very small HTML-to-text fallback for the snippet when only HTML is present. */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<(head|style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
