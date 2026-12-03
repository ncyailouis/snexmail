import { and, asc, eq, isNull } from "drizzle-orm";
import {
  attachments as attachmentsTable,
  auditLogs,
  drafts,
  emailAddresses,
  mailboxSettings,
  messageRecipients,
  messages,
  sendingLogs,
} from "@mail/database";
import {
  MAX_STORED_BODY_BYTES,
  attachmentKey,
  newId,
  normalizeMessageId,
  rawMessageKey,
  sanitizeHtml,
  truncateUtf8,
  type ParsedAddress,
} from "@mail/shared";
import { recordAudit } from "./audit";
import { addressBelongsToDomain } from "./mailboxes";
import { findFolderByKind } from "./messages";
import { serverEnv } from "./env";
import { getDb } from "./db";
import { deleteObject, putObject } from "./r2";
import { sendMailerooEmail, MailerooError, newReferenceId } from "./maileroo";
import { buildRawMime, htmlToPlainText } from "./mime";
import type { PreparedAttachment } from "./attachments";

/**
 * Outbound message flow.
 *
 *  1. Validate the From address belongs to this deployment's domain.
 *  2. Write the message, recipients, attachment metadata, a `queued` sending
 *     log and an audit entry.
 *  3. Upload the raw MIME copy and attachment bytes to R2.
 *  4. Hand the message to Maileroo.
 *
 * The record is only reported to the user as sent when Maileroo accepts it. If
 * the provider rejects the message, the R2 objects and the outbound message are
 * removed and the sending log is kept as a failed attempt, so the Sent folder
 * never contains mail that was not delivered.
 */

export interface SendInput {
  mailboxId: string;
  userId: string;
  fromAddressId?: string;
  to: ParsedAddress[];
  cc: ParsedAddress[];
  bcc: ParsedAddress[];
  subject: string;
  text?: string;
  html?: string;
  inReplyTo?: string;
  references?: string[];
  draftId?: string;
  attachments: PreparedAttachment[];
  ip: string | null;
  userAgent: string | null;
}

export type SendResult =
  | { ok: true; messageId: string; referenceId: string }
  | { ok: false; response: Response };

function providerErrorResponse(error: MailerooError): Response {
  const status = error.httpStatus === 413 ? 413 : error.retryable ? 502 : 422;
  return Response.json(
    {
      error: {
        code: error.retryable ? "upstream_error" : "unprocessable",
        message: error.retryable
          ? "The mail provider is temporarily unavailable. The message was not sent; try again."
          : "The mail provider rejected this message. The message was not sent.",
        details: {
          httpStatus: error.httpStatus,
          retryable: error.retryable,
          retryAfterSeconds: error.retryAfterSeconds,
        },
      },
    },
    {
      status,
      headers: {
        "cache-control": "no-store",
        ...(error.retryAfterSeconds ? { "retry-after": String(error.retryAfterSeconds) } : {}),
      },
    },
  );
}

export async function sendMessage(input: SendInput): Promise<SendResult> {
  const db = getDb();
  const env = serverEnv();
  const now = new Date();

  const fromRows = await db
    .select({
      id: emailAddresses.id,
      address: emailAddresses.address,
      displayName: emailAddresses.displayName,
    })
    .from(emailAddresses)
    .where(
      input.fromAddressId
        ? and(
            eq(emailAddresses.id, input.fromAddressId),
            eq(emailAddresses.mailboxId, input.mailboxId),
            eq(emailAddresses.isActive, true),
            isNull(emailAddresses.deletedAt),
          )
        : and(
            eq(emailAddresses.mailboxId, input.mailboxId),
            eq(emailAddresses.isPrimary, true),
            eq(emailAddresses.isActive, true),
            isNull(emailAddresses.deletedAt),
          ),
    )
    .orderBy(asc(emailAddresses.createdAt))
    .limit(1);

  const fromAddress = fromRows[0];
  if (!fromAddress) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "unprocessable", message: "This mailbox has no active From address." } },
        { status: 422 },
      ),
    };
  }
  if (!addressBelongsToDomain(fromAddress.address)) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "unprocessable", message: `The From address must be on @${env.mailDomain}.` } },
        { status: 422 },
      ),
    };
  }

  const subject = input.subject.trim();
  if (subject.length > 255) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "unprocessable", message: "The subject must be 255 characters or fewer." } },
        { status: 422 },
      ),
    };
  }

  const rawText = input.text?.trim() ? input.text : htmlToPlainText(input.html ?? "");
  let html = input.html?.trim() ? input.html : null;

  // Append the mailbox signature. It is sanitised like any other HTML so a
  // pasted script tag cannot leak into outbound mail.
  const settingsRows = await db
    .select({ signatureHtml: mailboxSettings.signatureHtml })
    .from(mailboxSettings)
    .where(eq(mailboxSettings.mailboxId, input.mailboxId))
    .limit(1);
  const signatureHtml = settingsRows[0]?.signatureHtml?.trim();
  let bodyText = rawText;
  if (signatureHtml) {
    const signatureText = htmlToPlainText(signatureHtml);
    if (signatureText) bodyText = `${rawText}\n\n-- \n${signatureText}`;
    if (html) {
      const safeSignature = sanitizeHtml(signatureHtml).html;
      html = `${html}<div style="margin-top:1.5em;border-top:1px solid #e5e7eb;padding-top:1em">${safeSignature}</div>`;
    }
  }

  if (!bodyText.trim() && !html) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "unprocessable", message: "A message needs a text or HTML body." } },
        { status: 422 },
      ),
    };
  }

  const sentFolderId = await findFolderByKind(db, input.mailboxId, "sent");
  if (!sentFolderId) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "internal_error", message: "This mailbox is missing its Sent folder." } },
        { status: 500 },
      ),
    };
  }

  const messageId = newId();
  const messageIdHeader = `${messageId}@${env.mailDomain}`;
  const referenceId = newReferenceId();
  const sendingLogId = newId();
  const threadId =
    normalizeMessageId(input.references?.[0]) ??
    normalizeMessageId(input.inReplyTo) ??
    normalizeMessageId(messageIdHeader);

  const storedText = truncateUtf8(bodyText, MAX_STORED_BODY_BYTES);
  const storedHtml = html ? truncateUtf8(html, MAX_STORED_BODY_BYTES) : null;
  const flat = (storedText.value || "").replace(/\s+/g, " ").trim();
  const snippet = flat.length <= 200 ? flat : `${flat.slice(0, 199).trimEnd()}…`;
  const toSummary = input.to
    .map((entry) => (entry.name ? `${entry.name} <${entry.email}>` : entry.email))
    .join(", ")
    .slice(0, 500);

  const rawMime = buildRawMime({
    from: { name: fromAddress.displayName, email: fromAddress.address },
    to: input.to,
    cc: input.cc,
    subject,
    text: bodyText,
    html,
    messageId: messageIdHeader,
    date: now,
    attachments: input.attachments.map((attachment) => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      contentBase64: attachment.base64,
    })),
  });

  const rawKey = rawMessageKey(input.mailboxId, messageId);
  const uploadedKeys: string[] = [];

  const attachmentRecords = input.attachments.map((attachment) => {
    const id = newId();
    return {
      id,
      key: attachmentKey(input.mailboxId, messageId, id),
      attachment,
    };
  });

  const cleanupSources = async (): Promise<void> => {
    await Promise.allSettled(input.attachments.map((attachment) => deleteObject(attachment.sourceKey)));
  };

  try {
    await putObject(rawKey, rawMime, "message/rfc822", {
      mailboxId: input.mailboxId,
      messageId,
    });
    uploadedKeys.push(rawKey);

    await Promise.all(
      attachmentRecords.map(async (record) => {
        await putObject(record.key, record.attachment.bytes, record.attachment.contentType, {
          mailboxId: input.mailboxId,
          messageId,
          attachmentId: record.id,
        });
        uploadedKeys.push(record.key);
      }),
    );
  } catch (error) {
    await Promise.allSettled(uploadedKeys.map((key) => deleteObject(key)));
    await cleanupSources();
    console.error(
      JSON.stringify({
        level: "error",
        event: "send.r2_failed",
        mailboxId: input.mailboxId,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return {
      ok: false,
      response: Response.json(
        { error: { code: "upstream_error", message: "Could not store the outgoing message." } },
        { status: 502 },
      ),
    };
  }

  const recipientRows = [
    ...input.to.map((entry) => ({ kind: "to" as const, entry })),
    ...input.cc.map((entry) => ({ kind: "cc" as const, entry })),
    ...input.bcc.map((entry) => ({ kind: "bcc" as const, entry })),
  ];

  try {
    await db.batch([
      db.insert(messages).values({
        id: messageId,
        mailboxId: input.mailboxId,
        folderId: sentFolderId,
        direction: "outbound",
        messageIdHeader,
        inReplyTo: normalizeMessageId(input.inReplyTo),
        referencesHeader: input.references?.length ? input.references.join(" ") : null,
        threadId,
        subject,
        fromName: fromAddress.displayName,
        fromEmail: fromAddress.address,
        toSummary,
        snippet,
        bodyText: storedText.value,
        bodyHtml: storedHtml?.value ?? null,
        rawR2Key: rawKey,
        rawSize: rawMime.byteLength,
        hasAttachments: attachmentRecords.length > 0,
        isRead: true,
        isStarred: false,
        isDraft: false,
        isDeleted: false,
        receivedAt: now,
        sentAt: now,
        sizeBytes: rawMime.byteLength,
        spamScore: 0,
        spamStatus: "clean",
        authTrusted: false,
      }),
      db.insert(messageRecipients).values(
        recipientRows.map((row) => ({
          id: newId(),
          messageId,
          kind: row.kind,
          name: row.entry.name,
          email: row.entry.email,
        })),
      ),
      ...(attachmentRecords.length > 0
        ? [
            db.insert(attachmentsTable).values(
              attachmentRecords.map((record) => ({
                id: record.id,
                messageId,
                filename: record.attachment.filename,
                contentType: record.attachment.contentType,
                sizeBytes: record.attachment.sizeBytes,
                r2Key: record.key,
                contentId: null,
                isInline: false,
                checksum: null,
              })),
            ),
          ]
        : []),
      db.insert(sendingLogs).values({
        id: sendingLogId,
        mailboxId: input.mailboxId,
        messageId,
        userId: input.userId,
        provider: "maileroo",
        referenceId,
        status: "queued",
        attempt: 1,
        requestJson: JSON.stringify({
          recipients: recipientRows.length,
          subjectLength: subject.length,
          attachments: attachmentRecords.length,
        }),
      }),
      db.insert(auditLogs).values({
        id: newId(),
        mailboxId: input.mailboxId,
        actorId: input.userId,
        action: "message.send_attempted",
        targetType: "message",
        targetId: messageId,
        metadata: JSON.stringify({ referenceId, recipients: recipientRows.length }),
        ip: input.ip,
        userAgent: input.userAgent,
      }),
    ]);
  } catch (error) {
    await Promise.allSettled(uploadedKeys.map((key) => deleteObject(key)));
    await cleanupSources();
    console.error(
      JSON.stringify({
        level: "error",
        event: "send.store_failed",
        mailboxId: input.mailboxId,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return {
      ok: false,
      response: Response.json(
        { error: { code: "internal_error", message: "Could not save the outgoing message." } },
        { status: 500 },
      ),
    };
  }

  let result: Awaited<ReturnType<typeof sendMailerooEmail>>;
  try {
    result = await sendMailerooEmail({
      from: { email: fromAddress.address, name: fromAddress.displayName },
      to: input.to.map((entry) => ({ email: entry.email, name: entry.name })),
      cc: input.cc.length > 0 ? input.cc.map((entry) => ({ email: entry.email, name: entry.name })) : undefined,
      bcc: input.bcc.length > 0 ? input.bcc.map((entry) => ({ email: entry.email, name: entry.name })) : undefined,
      subject,
      text: bodyText,
      html: html ?? undefined,
      referenceId,
      tracking: false,
      attachments: input.attachments.map((attachment) => ({
        filename: attachment.filename,
        contentType: attachment.contentType,
        contentBase64: attachment.base64,
      })),
    });
  } catch (error) {
    const mailerooError =
      error instanceof MailerooError
        ? error
        : new MailerooError(error instanceof Error ? error.message : String(error), {
            retryable: true,
          });

    await db
      .update(sendingLogs)
      .set({
        status: "failed",
        httpStatus: mailerooError.httpStatus,
        errorCode: String(mailerooError.httpStatus ?? "network"),
        errorMessage: mailerooError.message.slice(0, 1_000),
        updatedAt: new Date(),
      })
      .where(eq(sendingLogs.id, sendingLogId))
      .catch(() => undefined);

    await db
      .delete(messages)
      .where(and(eq(messages.id, messageId), eq(messages.mailboxId, input.mailboxId)))
      .catch(() => undefined);

    await Promise.allSettled(uploadedKeys.map((key) => deleteObject(key)));
    await cleanupSources();

    await recordAudit(db, {
      mailboxId: input.mailboxId,
      actorId: input.userId,
      action: "message.send_failed",
      targetType: "message",
      targetId: messageId,
      metadata: {
        referenceId,
        httpStatus: mailerooError.httpStatus,
        retryable: mailerooError.retryable,
      },
      ip: input.ip,
      userAgent: input.userAgent,
    }).catch(() => undefined);

    return { ok: false, response: providerErrorResponse(mailerooError) };
  }

  // The provider has accepted the message. Everything below is bookkeeping and
  // must never remove a message that was actually sent.
  await db
    .update(sendingLogs)
    .set({
      status: "accepted",
      httpStatus: result.httpStatus,
      responseJson: JSON.stringify(result.raw).slice(0, 8_000),
      updatedAt: new Date(),
    })
    .where(eq(sendingLogs.id, sendingLogId))
    .catch(() => undefined);

  if (input.draftId) {
    await db
      .delete(drafts)
      .where(
        and(
          eq(drafts.id, input.draftId),
          eq(drafts.mailboxId, input.mailboxId),
          eq(drafts.userId, input.userId),
        ),
      )
      .catch(() => undefined);
  }

  await cleanupSources();

  await recordAudit(db, {
    mailboxId: input.mailboxId,
    actorId: input.userId,
    action: "message.sent",
    targetType: "message",
    targetId: messageId,
    metadata: { referenceId: result.referenceId, recipients: recipientRows.length },
    ip: input.ip,
    userAgent: input.userAgent,
  }).catch(() => undefined);

  return { ok: true, messageId, referenceId: result.referenceId };
}
