import { and, eq, isNull } from "drizzle-orm";
import { folders, messages } from "@mail/database";
import { folderUpdateSchema, jsonOk, noContent } from "@mail/shared";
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
import { findFolderByKind } from "@/lib/messages";

type Ctx = { params: Promise<{ mailboxId: string; folderId: string }> };

export const dynamic = "force-dynamic";

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, folderId } = await params;
  const body = await parseJsonBody(request, folderUpdateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const rows = await db
    .select({ id: folders.id, isSystem: folders.isSystem })
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.mailboxId, mailboxId),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  const folder = rows[0];
  if (!folder) return notFound();
  if (folder.isSystem) {
    return Response.json(
      { error: { code: "forbidden", message: "System folders cannot be renamed." } },
      { status: 403 },
    );
  }

  await db
    .update(folders)
    .set({
      name: body.data.name,
      sortOrder: body.data.sortOrder,
      updatedAt: new Date(),
    })
    .where(eq(folders.id, folderId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "folder.updated",
    targetType: "folder",
    targetId: folderId,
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

  const { mailboxId, folderId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const rows = await db
    .select({ id: folders.id, isSystem: folders.isSystem })
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.mailboxId, mailboxId),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  const folder = rows[0];
  if (!folder) return notFound();
  if (folder.isSystem) {
    return Response.json(
      { error: { code: "forbidden", message: "System folders cannot be deleted." } },
      { status: 403 },
    );
  }

  const inboxId = await findFolderByKind(db, mailboxId, "inbox");
  if (inboxId) {
    await db
      .update(messages)
      .set({ folderId: inboxId, updatedAt: new Date() })
      .where(and(eq(messages.mailboxId, mailboxId), eq(messages.folderId, folderId)));
  }
  await db
    .update(folders)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(folders.id, folderId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "folder.deleted",
    targetType: "folder",
    targetId: folderId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return noContent();
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Folder not found." } }, { status: 404 });
}
