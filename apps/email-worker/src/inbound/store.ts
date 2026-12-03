import {
  MAX_RAW_MESSAGE_BYTES,
  MAX_STORED_BODY_BYTES,
  attachmentKey,
  inlineAttachmentKey,
  isEmailAddress,
  newId,
  normalizeEmail,
  normalizeEnvelopeSender,
  normalizeMessageId,
  parseAddress,
  parseAuthenticationResults,
  rawMessageKey,
  scoreMessage,
  type AuthenticationResults,
  type ParsedAddress,
  type SpamStatus,
} from "@mail/shared";
import PostalMime, { type Address, type Email as ParsedEmail, type Mailbox } from "postal-mime";
import type { Logger } from "../logger";
import {
  buildSnippet,
  deriveThreadId,
  formatAddressList,
  htmlToText,
  sanitizeFilename,
  selectAttachments,
  sha256Hex,
  truncateUtf8,
  type AttachmentCandidate,
} from "./compose";
import { extractHeaderBlockText, firstHeaderValue, readStreamWithLimit } from "./headers";
import type {
  AttachmentInsert,
  DeliveryFolderKind,
  InboundRepository,
  RecipientInsert,
} from "./repository";

/**
 * Inbound message pipeline.
 *
 * Order of operations is deliberate:
 *
 *  1. Resolve the mailbox from the envelope recipient. Unknown recipients are
 *     rejected before any expensive work.
 *  2. Read the raw message once, behind a hard size ceiling.
 *  3. Parse Authentication-Results from the raw header bytes (never from the
 *     merged `message.headers` map), then de-duplicate by Message-ID.
 *  4. Parse MIME and score the message.
 *  5. Upload the raw MIME and every accepted attachment to R2 *first*.
 *  6. Write the message, recipients, attachments and audit entry in one
 *     `db.batch()`, which D1 executes atomically in the Workers runtime.
 *
 * If step 5 or 6 fails, the objects written in step 5 are deleted again so a
 * retry cannot leave orphaned blobs behind.
 */

export interface InboundMessageLike {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  /** Cloudflare rejects the message at SMTP level with this reason. */
  setReject(reason: string): void;
}

export interface InboundDeps {
  repository: InboundRepository;
  bucket: R2Bucket;
  logger: Logger;
}

export type InboundResult =
  | {
      status: "stored";
      messageId: string;
      mailboxId: string;
      folderKind: DeliveryFolderKind;
      spamStatus: SpamStatus;
      spamScore: number;
    }
  | { status: "duplicate"; messageId: string; mailboxId: string }
  | { status: "rejected"; reason: string };

export interface ProcessOptions {
  /** Injectable clock; tests pin it so timestamps are deterministic. */
  now?: Date;
}

const SNIPPET_LENGTH = 200;
const MAX_SUBJECT_BYTES = 2_000;
const MAX_RECIPIENTS = 100;
const MAX_SPAM_REASONS_BYTES = 2_000;
const MAX_AUDIT_BYTES = 4_000;
const FALLBACK_FROM = "mailer-daemon@localhost";

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function toBytes(content: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (typeof content === "string") return new TextEncoder().encode(content);
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

/** Flattens RFC 5322 groups and takes the first mailbox of a `from` address. */
function mailboxesOf(address: Address | undefined): Mailbox[] {
  if (!address) return [];
  if (address.group) return address.group;
  return [{ name: address.name, address: address.address }];
}

function firstMailbox(address: Address | undefined): Mailbox | null {
  return mailboxesOf(address)[0] ?? null;
}

function addressesOf(list: Address[] | undefined): ParsedAddress[] {
  if (!list) return [];
  const result: ParsedAddress[] = [];
  for (const entry of list) {
    for (const mailbox of mailboxesOf(entry)) {
      const email = normalizeEmail(mailbox.address);
      if (!isEmailAddress(email)) continue;
      const name = mailbox.name.trim();
      result.push({ name: name.length > 0 ? name : null, email });
    }
  }
  return result;
}

/** Best-effort body text for a message that `postal-mime` could not parse. */
function fallbackBodyText(bytes: Uint8Array): string {
  const window = bytes.subarray(0, Math.min(bytes.byteLength, MAX_STORED_BODY_BYTES * 2));
  const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(window);
  const crlf = text.indexOf("\r\n\r\n");
  const lf = text.indexOf("\n\n");
  const start = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf + 4 : lf >= 0 ? lf + 2 : 0;
  return truncateUtf8(text.slice(start), MAX_STORED_BODY_BYTES).value;
}

function headerFallbackAddress(headerBlock: string): ParsedAddress | null {
  const raw = firstHeaderValue(headerBlock, "from");
  return raw ? parseAddress(raw) : null;
}

/** Deterministic JSON for the audit trail; never contains message bodies. */
function auditMetadata(value: Record<string, unknown>): string {
  const json = JSON.stringify(value);
  return json.length <= MAX_AUDIT_BYTES ? json : `${json.slice(0, MAX_AUDIT_BYTES - 1)}…`;
}

function safeForLog(value: string): string {
  return value.length <= 320 ? value : `${value.slice(0, 319)}…`;
}

/* -------------------------------------------------------------------------- */
/* Pipeline                                                                   */
/* -------------------------------------------------------------------------- */

export async function processInboundMessage(
  deps: InboundDeps,
  message: InboundMessageLike,
  options: ProcessOptions = {},
): Promise<InboundResult> {
  const { repository, bucket, logger } = deps;
  const receivedAt = options.now ?? new Date();

  const mailbox = await repository.resolveMailbox(message.to);
  if (!mailbox) {
    logger.warn("inbound.unknown_recipient", { recipient: safeForLog(message.to) });
    return { status: "rejected", reason: "recipient address is not configured" };
  }

  const read = await readStreamWithLimit(message.raw, MAX_RAW_MESSAGE_BYTES);
  if (read.tooLarge) {
    logger.warn("inbound.too_large", {
      mailboxId: mailbox.mailboxId,
      limitBytes: MAX_RAW_MESSAGE_BYTES,
    });
    return { status: "rejected", reason: "message exceeds the size limit" };
  }

  const bytes = read.bytes;
  if (bytes.byteLength === 0) {
    logger.warn("inbound.empty", { mailboxId: mailbox.mailboxId });
    return { status: "rejected", reason: "message is empty" };
  }

  const headerBlock = extractHeaderBlockText(bytes);
  const auth: AuthenticationResults = parseAuthenticationResults(headerBlock);
  const inReplyToHeader = normalizeMessageId(firstHeaderValue(headerBlock, "in-reply-to"));
  const referencesHeader = firstHeaderValue(headerBlock, "references");

  const messageIdHeader = normalizeMessageId(firstHeaderValue(headerBlock, "message-id"));
  if (messageIdHeader) {
    const existing = await repository.findExistingMessage(mailbox.mailboxId, messageIdHeader);
    if (existing) {
      logger.info("inbound.duplicate", {
        mailboxId: mailbox.mailboxId,
        messageId: existing,
      });
      return { status: "duplicate", messageId: existing, mailboxId: mailbox.mailboxId };
    }
  }

  let parsed: ParsedEmail | null = null;
  try {
    parsed = await PostalMime.parse(bytes);
  } catch (error) {
    logger.warn("inbound.parse_failed", {
      mailboxId: mailbox.mailboxId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const headerFrom = firstMailbox(parsed?.from);
  const headerFallback = parsed ? null : headerFallbackAddress(headerBlock);
  const envelopeSender = normalizeEnvelopeSender(message.from);
  // Policy is evaluated against the envelope sender when it exists, because
  // that is the address that actually authenticated. The visible `From:` is
  // used only when the envelope has no usable sender (e.g. a bounce).
  const senderEmail = envelopeSender ?? (headerFrom ? normalizeEmail(headerFrom.address) : null);
  const policyEmail = senderEmail ?? FALLBACK_FROM;
  const visibleFrom = headerFrom
    ? { name: headerFrom.name, email: normalizeEmail(headerFrom.address) }
    : headerFallback;
  const fromEmail =
    visibleFrom && isEmailAddress(visibleFrom.email) ? visibleFrom.email : policyEmail;
  const fromName = visibleFrom?.name?.trim() || null;

  const subject = truncateUtf8(parsed?.subject ?? "", MAX_SUBJECT_BYTES).value;
  const textBody = parsed?.text ?? (parsed?.html ? htmlToText(parsed.html) : fallbackBodyText(bytes));
  const htmlBody = parsed?.html ?? null;
  const storedText = truncateUtf8(textBody, MAX_STORED_BODY_BYTES);
  const storedHtml = htmlBody ? truncateUtf8(htmlBody, MAX_STORED_BODY_BYTES) : null;
  const snippet = buildSnippet(textBody, htmlBody ?? "", SNIPPET_LENGTH);

  const policy = await repository.loadSenderPolicy(mailbox.mailboxId, policyEmail);
  const priorMessages = await repository.countPriorMessages(mailbox.mailboxId, policyEmail);

  const score = scoreMessage({
    fromEmail: policyEmail,
    fromName,
    fromDomain: policyEmail.slice(policyEmail.lastIndexOf("@") + 1),
    subject,
    text: textBody,
    html: htmlBody ?? "",
    auth,
    allowlisted: policy.allowedBy !== null,
    blocklisted: policy.blockedBy !== null,
    priorMessagesFromSender: priorMessages,
  });

  const spamReasons = truncateUtf8(JSON.stringify(score.reasons), MAX_SPAM_REASONS_BYTES).value;
  const folderKind: DeliveryFolderKind =
    score.status === "spam" || score.status === "blocked" ? "spam" : "inbox";
  const folderId = await repository.resolveDeliveryFolder(mailbox.mailboxId, folderKind);

  /* ------------------------------ Attachments ----------------------------- */

  const candidates: AttachmentCandidate[] = (parsed?.attachments ?? []).map((part) => ({
    filename: sanitizeFilename(part.filename ?? "attachment"),
    contentType: part.mimeType || "application/octet-stream",
    contentId: part.contentId ? part.contentId.replace(/^</, "").replace(/>$/, "") : null,
    isInline: part.disposition === "inline" || Boolean(part.contentId) || part.related === true,
    bytes: toBytes(part.content),
  }));
  const selection = selectAttachments(candidates);

  if (selection.skipped.length > 0) {
    logger.warn("inbound.attachments_skipped", {
      mailboxId: mailbox.mailboxId,
      skipped: selection.skipped.length,
      detail: selection.skipped
        .map((entry) => `${entry.reason}:${entry.filename}`)
        .join(",")
        .slice(0, 500),
    });
  }

  /* ------------------------------- R2 upload ------------------------------ */

  const messageId = newId();
  const rawKey = rawMessageKey(mailbox.mailboxId, messageId);
  const uploadedKeys: string[] = [];

  const attachmentRecords = selection.accepted.map((candidate) => {
    const id = newId();
    return {
      id,
      key: candidate.isInline
        ? inlineAttachmentKey(mailbox.mailboxId, messageId, id)
        : attachmentKey(mailbox.mailboxId, messageId, id),
      candidate,
    };
  });

  try {
    const rawChecksum = await sha256Hex(bytes);
    await bucket.put(rawKey, bytes, {
      httpMetadata: { contentType: "message/rfc822" },
      customMetadata: {
        mailboxId: mailbox.mailboxId,
        messageId,
        sha256: rawChecksum,
      },
    });
    uploadedKeys.push(rawKey);

    const checksums = await Promise.all(
      attachmentRecords.map((record) => sha256Hex(record.candidate.bytes)),
    );

    await Promise.all(
      attachmentRecords.map(async (record, index) => {
        await bucket.put(record.key, record.candidate.bytes, {
          httpMetadata: { contentType: record.candidate.contentType },
          customMetadata: {
            mailboxId: mailbox.mailboxId,
            messageId,
            attachmentId: record.id,
            sha256: checksums[index] ?? "",
          },
        });
        uploadedKeys.push(record.key);
      }),
    );

    /* ------------------------------ Recipients ---------------------------- */

    const recipientRows: Array<{
      id: string;
      kind: "to" | "cc";
      name: string | null;
      email: string;
    }> = [];
    const seen = new Set<string>();
    const pushRecipient = (kind: "to" | "cc", entry: ParsedAddress) => {
      const key = `${kind}:${entry.email}`;
      if (seen.has(key) || recipientRows.length >= MAX_RECIPIENTS) return;
      seen.add(key);
      recipientRows.push({ id: newId(), kind, name: entry.name, email: entry.email });
    };

    const toList = addressesOf(parsed?.to);
    const ccList = addressesOf(parsed?.cc);
    for (const entry of toList) pushRecipient("to", entry);
    for (const entry of ccList) pushRecipient("cc", entry);
    pushRecipient("to", { name: null, email: mailbox.address });

    const toSummary = formatAddressList(
      toList.length > 0 ? toList : [{ name: null, email: mailbox.address }],
    );
    const replyTo = addressesOf(parsed?.replyTo)[0] ?? null;

    /* -------------------------------- Write ------------------------------- */

    const recipients: RecipientInsert[] = recipientRows.map((row) => ({
      id: row.id,
      messageId,
      kind: row.kind,
      name: row.name,
      email: row.email,
    }));

    const attachments: AttachmentInsert[] = attachmentRecords.map((record, index) => ({
      id: record.id,
      messageId,
      filename: record.candidate.filename,
      contentType: record.candidate.contentType,
      sizeBytes: record.candidate.bytes.byteLength,
      r2Key: record.key,
      contentId: record.candidate.contentId,
      isInline: record.candidate.isInline,
      checksum: checksums[index] ?? null,
    }));

    await repository.createMessage({
      message: {
        id: messageId,
        mailboxId: mailbox.mailboxId,
        folderId,
        direction: "inbound",
        messageIdHeader,
        inReplyTo: inReplyToHeader,
        referencesHeader: referencesHeader
          ? truncateUtf8(referencesHeader, MAX_SUBJECT_BYTES).value
          : null,
        threadId: deriveThreadId({
          messageId: messageIdHeader,
          inReplyTo: inReplyToHeader,
          references: referencesHeader,
        }),
        subject,
        fromName,
        fromEmail,
        replyToEmail: replyTo?.email ?? null,
        toSummary,
        snippet,
        bodyText: storedText.value,
        bodyHtml: storedHtml?.value ?? null,
        rawR2Key: rawKey,
        rawSize: bytes.byteLength,
        hasAttachments: attachmentRecords.length > 0,
        isRead: false,
        isStarred: false,
        isDraft: false,
        isDeleted: false,
        receivedAt,
        sizeBytes: bytes.byteLength,
        spamScore: score.score,
        spamStatus: score.status,
        spamReasons,
        authSpf: auth.present ? auth.spf : null,
        authDkim: auth.present ? auth.dkim : null,
        authDmarc: auth.present ? auth.dmarc : null,
        authTrusted: auth.trusted,
      },
      recipients,
      attachments,
      audit: {
        id: newId(),
        mailboxId: mailbox.mailboxId,
        actorId: null,
        action: "message.received",
        targetType: "message",
        targetId: messageId,
        metadata: auditMetadata({
          envelopeFrom: envelopeSender,
          envelopeTo: safeForLog(message.to),
          resolvedAddress: mailbox.address,
          folder: folderKind,
          spamScore: score.score,
          spamStatus: score.status,
          auth: {
            present: auth.present,
            trusted: auth.trusted,
            spf: auth.spf,
            dkim: auth.dkim,
            dmarc: auth.dmarc,
          },
          attachmentsStored: attachmentRecords.length,
          attachmentsSkipped: selection.skipped,
          bodyTruncated: storedText.truncated || storedHtml?.truncated === true,
          parsed: parsed !== null,
        }),
      },
    });
  } catch (error) {
    await Promise.allSettled(uploadedKeys.map((key) => bucket.delete(key)));
    logger.error("inbound.store_failed", {
      mailboxId: mailbox.mailboxId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  logger.info("inbound.stored", {
    mailboxId: mailbox.mailboxId,
    messageId,
    folder: folderKind,
    spamStatus: score.status,
    spamScore: score.score,
    attachments: attachmentRecords.length,
    bytes: bytes.byteLength,
  });

  return {
    status: "stored",
    messageId,
    mailboxId: mailbox.mailboxId,
    folderKind,
    spamStatus: score.status,
    spamScore: score.score,
  };
}
