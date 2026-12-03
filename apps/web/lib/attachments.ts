import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_TOTAL_ATTACHMENT_BYTES,
  isSafeObjectKey,
  sanitizeFilename,
} from "@mail/shared";
import { getObject } from "./r2";

/**
 * Outbound attachments use direct-to-R2 uploads.
 *
 * Vercel caps a serverless request body at 4.5 MB, which is well below the
 * 15 MiB attachment limit. The browser therefore asks for a signed PUT URL,
 * uploads the bytes straight to the private bucket, and sends only an object
 * reference. The reference is validated (mailbox prefix, size, ownership)
 * before the message is handed to Maileroo.
 */

export interface AttachmentRef {
  key: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface PreparedAttachment {
  filename: string;
  contentType: string;
  sizeBytes: number;
  bytes: Uint8Array;
  base64: string;
  /** Outbox object, removed after a send attempt. */
  sourceKey: string;
}

export type LoadResult =
  | { ok: true; attachments: PreparedAttachment[] }
  | { ok: false; status: number; message: string };

const MIME_TYPE_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i;

function normalizeContentType(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return MIME_TYPE_RE.test(trimmed) ? trimmed.toLowerCase() : "application/octet-stream";
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function outboxKey(mailboxId: string, attachmentId: string): string {
  return `outbox/${mailboxId}/${attachmentId}`;
}

export function isOutboxKey(mailboxId: string, key: string): boolean {
  return isSafeObjectKey(key) && key.startsWith(`outbox/${mailboxId}/`) && !key.endsWith("/");
}

export async function loadOutboundAttachments(
  mailboxId: string,
  refs: readonly AttachmentRef[],
): Promise<LoadResult> {
  if (refs.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return {
      ok: false,
      status: 422,
      message: `A message may include at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`,
    };
  }

  const attachments: PreparedAttachment[] = [];
  let totalBytes = 0;

  for (const ref of refs) {
    if (!isOutboxKey(mailboxId, ref.key)) {
      return { ok: false, status: 403, message: "That attachment does not belong to this mailbox." };
    }
    if (ref.sizeBytes > MAX_ATTACHMENT_BYTES) {
      return { ok: false, status: 413, message: `Attachment "${ref.filename}" exceeds the 15 MiB limit.` };
    }

    const object = await getObject(ref.key);
    if (!object.ok || !object.body) {
      return {
        ok: false,
        status: 404,
        message: `Attachment "${ref.filename}" was not uploaded. Try attaching it again.`,
      };
    }

    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength === 0) {
      return { ok: false, status: 422, message: `Attachment "${ref.filename}" is empty.` };
    }
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      return { ok: false, status: 413, message: `Attachment "${ref.filename}" exceeds the 15 MiB limit.` };
    }
    if (totalBytes + bytes.byteLength > MAX_TOTAL_ATTACHMENT_BYTES) {
      return { ok: false, status: 413, message: "Attachments exceed the 20 MiB total limit." };
    }

    totalBytes += bytes.byteLength;
    attachments.push({
      filename: sanitizeFilename(ref.filename),
      contentType: normalizeContentType(ref.contentType),
      sizeBytes: bytes.byteLength,
      bytes,
      base64: toBase64(bytes),
      sourceKey: ref.key,
    });
  }

  return { ok: true, attachments };
}
