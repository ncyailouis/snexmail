import { and, eq } from "drizzle-orm";
import { attachments, folders, messages } from "@mail/database";
import { jsonOk, messagePatchSchema, noContent } from "@mail/shared";
import {
  isResponse,
  parseJsonBody,
  requestMeta,
  requireApiUser,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { recordAudit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";
import { findFolderByKind, getMessageDetail, patchMessage } from "@/lib/messages";
import { deleteObject } from "@/lib/r2";

type Ctx = { params: Promise<{ mailboxId: string; messageId: string }> };

export const dynamic = "force-dynamic";

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId, messageId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const result = await getMessageDetail(db, mailboxId, messageId);
  if (!result.ok) return notFound();

  return jsonOk({ message: result.detail });
});

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, messageId } = await params;
  const body = await parseJsonBody(request, messagePatchSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const updated = await patchMessage(db, mailboxId, messageId, body.data);
  if (!updated) return notFound();

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "message.updated",
    targetType: "message",
    targetId: messageId,
    metadata: { fields: Object.keys(body.data) },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ ok: true });
});

export const DELETE = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, messageId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const rows = await db
    .select({
      id: messages.id,
      folderKind: folders.kind,
      rawR2Key: messages.rawR2Key,
    })
    .from(messages)
    .innerJoin(folders, eq(messages.folderId, folders.id))
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.mailboxId, mailboxId),
        eq(messages.isDeleted, false),
      ),
    )
    .limit(1);
  const message = rows[0];
  if (!message) return notFound();

  const meta = requestMeta(request);
  const trashId = await findFolderByKind(db, mailboxId, "trash");

  if (message.folderKind === "trash" || !trashId) {
    const attachmentRows = await db
      .select({ r2Key: attachments.r2Key })
      .from(attachments)
      .where(eq(attachments.messageId, messageId));

    await db
      .delete(messages)
      .where(and(eq(messages.id, messageId), eq(messages.mailboxId, mailboxId)));

    if (message.rawR2Key) await deleteObject(message.rawR2Key).catch(() => undefined);
    await Promise.allSettled(attachmentRows.map((row) => deleteObject(row.r2Key)));

    await recordAudit(db, {
      mailboxId,
      actorId: user.id,
      action: "message.deleted",
      targetType: "message",
      targetId: messageId,
      metadata: { permanent: true },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  } else {
    await db
      .update(messages)
      .set({ folderId: trashId, updatedAt: new Date() })
      .where(and(eq(messages.id, messageId), eq(messages.mailboxId, mailboxId)));

    await recordAudit(db, {
      mailboxId,
      actorId: user.id,
      action: "message.trashed",
      targetType: "message",
      targetId: messageId,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  return noContent();
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Message not found." } }, { status: 404 });
}
