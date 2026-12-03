import { sendMessageSchema } from "@mail/shared";
import { z } from "zod";
import {
  isResponse,
  parseJsonBody,
  requestMeta,
  requireApiUser,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";
import { loadOutboundAttachments } from "@/lib/attachments";
import { sendMessage } from "@/lib/send";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

const attachmentRefSchema = z.object({
  key: z.string().min(1).max(512),
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().max(200).optional(),
  sizeBytes: z.number().int().min(1).max(15 * 1024 * 1024),
});

const bodySchema = sendMessageSchema
  .omit({ mailboxId: true })
  .extend({ attachments: z.array(attachmentRefSchema).max(20).optional() });

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, bodySchema, 2 * 1024 * 1024);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const loaded = await loadOutboundAttachments(
    mailboxId,
    (body.data.attachments ?? []).map((entry) => ({
      key: entry.key,
      filename: entry.filename,
      contentType: entry.contentType ?? "application/octet-stream",
      sizeBytes: entry.sizeBytes,
    })),
  );
  if (!loaded.ok) {
    return Response.json(
      { error: { code: loaded.status === 403 ? "forbidden" : loaded.status === 404 ? "not_found" : "unprocessable", message: loaded.message } },
      { status: loaded.status },
    );
  }

  const meta = requestMeta(request);
  const result = await sendMessage({
    mailboxId,
    userId: user.id,
    fromAddressId: body.data.fromAddressId,
    to: body.data.to.map((entry) => ({ name: entry.name ?? null, email: entry.email })),
    cc: (body.data.cc ?? []).map((entry) => ({ name: entry.name ?? null, email: entry.email })),
    bcc: (body.data.bcc ?? []).map((entry) => ({ name: entry.name ?? null, email: entry.email })),
    subject: body.data.subject,
    text: body.data.text,
    html: body.data.html,
    inReplyTo: body.data.inReplyTo,
    references: body.data.references,
    draftId: body.data.draftId,
    attachments: loaded.attachments,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  if (!result.ok) return result.response;

  return Response.json(
    { messageId: result.messageId, referenceId: result.referenceId },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
});
