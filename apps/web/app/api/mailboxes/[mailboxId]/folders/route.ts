import { and, desc, eq, isNull } from "drizzle-orm";
import { folders } from "@mail/database";
import { folderCreateSchema, jsonOk, newId } from "@mail/shared";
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
import { listFolders } from "@/lib/messages";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  return jsonOk({ folders: await listFolders(db, mailboxId) });
});

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, folderCreateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const existing = await db
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.mailboxId, mailboxId), isNull(folders.deletedAt)));
  if (existing.length >= 100) {
    return Response.json(
      { error: { code: "unprocessable", message: "A mailbox can have at most 100 folders." } },
      { status: 422 },
    );
  }

  const duplicate = await db
    .select({ id: folders.id })
    .from(folders)
    .where(
      and(
        eq(folders.mailboxId, mailboxId),
        eq(folders.name, body.data.name),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  if (duplicate.length > 0) {
    return Response.json(
      { error: { code: "conflict", message: "A folder with that name already exists." } },
      { status: 409 },
    );
  }

  const last = await db
    .select({ sortOrder: folders.sortOrder })
    .from(folders)
    .where(eq(folders.mailboxId, mailboxId))
    .orderBy(desc(folders.sortOrder))
    .limit(1);

  const id = newId();
  await db.insert(folders).values({
    id,
    mailboxId,
    name: body.data.name,
    kind: "custom",
    isSystem: false,
    sortOrder: body.data.sortOrder ?? (last[0]?.sortOrder ?? 0) + 1,
  });

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "folder.created",
    targetType: "folder",
    targetId: id,
    metadata: { name: body.data.name },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ id }, { status: 201 });
});
