import { eq } from "drizzle-orm";
import { mailboxes, type Database } from "@mail/database";
import { jsonOk, mailboxUpdateSchema, noContent } from "@mail/shared";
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

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  return jsonOk({ mailbox: access.access.mailbox, role: access.access.role, permissions: access.access.permissions });
});

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, mailboxUpdateSchema);
  if (!body.ok) return body.response;

  const db: Database = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  await db
    .update(mailboxes)
    .set({ name: body.data.name, updatedAt: new Date() })
    .where(eq(mailboxes.id, mailboxId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "mailbox.updated",
    targetType: "mailbox",
    targetId: mailboxId,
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

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;
  if (access.access.role !== "owner") {
    return Response.json(
      { error: { code: "forbidden", message: "Only the mailbox owner can delete it." } },
      { status: 403 },
    );
  }

  await db
    .update(mailboxes)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(mailboxes.id, mailboxId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "mailbox.deleted",
    targetType: "mailbox",
    targetId: mailboxId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return noContent();
});
