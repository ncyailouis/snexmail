import { and, eq } from "drizzle-orm";
import { attachments, messages } from "@mail/database";
import { isResponse, requireApiUser, withApi } from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";
import { getObject } from "@/lib/r2";

type Ctx = { params: Promise<{ mailboxId: string; messageId: string; attachmentId: string }> };

export const dynamic = "force-dynamic";

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export const GET = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId, messageId, attachmentId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const rows = await db
    .select({
      r2Key: attachments.r2Key,
      filename: attachments.filename,
      contentType: attachments.contentType,
      sizeBytes: attachments.sizeBytes,
    })
    .from(attachments)
    .innerJoin(messages, eq(attachments.messageId, messages.id))
    .where(
      and(
        eq(attachments.id, attachmentId),
        eq(attachments.messageId, messageId),
        eq(messages.mailboxId, mailboxId),
      ),
    )
    .limit(1);

  const attachment = rows[0];
  if (!attachment) return notFound();

  const range = request.headers.get("range");
  const object = await getObject(attachment.r2Key, range);
  if (!object.ok || !object.body) return notFound();

  const headers = new Headers({
    "content-type": attachment.contentType || "application/octet-stream",
    "content-disposition": contentDisposition(attachment.filename),
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  });

  const length = object.headers.get("content-length");
  if (length) headers.set("content-length", length);
  else headers.set("content-length", String(attachment.sizeBytes));
  const contentRange = object.headers.get("content-range");
  if (contentRange) headers.set("content-range", contentRange);
  if (object.status === 206) headers.set("accept-ranges", "bytes");

  return new Response(object.body, { status: object.status, headers });
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Attachment not found." } }, { status: 404 });
}
