import { and, eq } from "drizzle-orm";
import { mailboxMembers, mailboxPermissions } from "@mail/database";
import { jsonOk, memberUpdateSchema, newId, noContent } from "@mail/shared";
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

type Ctx = { params: Promise<{ mailboxId: string; memberId: string }> };

export const dynamic = "force-dynamic";

async function loadMember(
  mailboxId: string,
  memberId: string,
): Promise<{ id: string; role: string; userId: string } | null> {
  const rows = await getDb()
    .select({ id: mailboxMembers.id, role: mailboxMembers.role, userId: mailboxMembers.userId })
    .from(mailboxMembers)
    .where(and(eq(mailboxMembers.id, memberId), eq(mailboxMembers.mailboxId, mailboxId)))
    .limit(1);
  return rows[0] ?? null;
}

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const actor = await requireApiUser();
  if (isResponse(actor)) return actor;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, memberId } = await params;
  const body = await parseJsonBody(request, memberUpdateSchema);
  if (!body.ok) return body.response;

  if (body.data.role === "owner") {
    return Response.json(
      { error: { code: "unprocessable", message: "Ownership cannot be reassigned through this endpoint." } },
      { status: 422 },
    );
  }

  const db = getDb();
  const access = await requireMailboxAccess(db, actor.id, mailboxId, "manage_members");
  if (!access.ok) return access.response;

  const member = await loadMember(mailboxId, memberId);
  if (!member) return notFound();
  if (member.role === "owner") {
    return Response.json(
      { error: { code: "forbidden", message: "The owner's membership cannot be changed." } },
      { status: 403 },
    );
  }

  if (body.data.role) {
    await db
      .update(mailboxMembers)
      .set({ role: body.data.role, updatedAt: new Date() })
      .where(eq(mailboxMembers.id, memberId));
  }

  if (body.data.permissions) {
    await db.delete(mailboxPermissions).where(eq(mailboxPermissions.memberId, memberId));
    if (body.data.permissions.length > 0) {
      await db.insert(mailboxPermissions).values(
        body.data.permissions.map((permission) => ({
          id: newId(),
          memberId,
          permission,
        })),
      );
    }
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: actor.id,
    action: "member.updated",
    targetType: "mailbox_member",
    targetId: memberId,
    metadata: { role: body.data.role ?? null, permissions: body.data.permissions ?? null },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ ok: true });
});

export const DELETE = withApi<Ctx>(async (request, { params }) => {
  const actor = await requireApiUser();
  if (isResponse(actor)) return actor;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, memberId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, actor.id, mailboxId, "manage_members");
  if (!access.ok) return access.response;

  const member = await loadMember(mailboxId, memberId);
  if (!member) return notFound();
  if (member.role === "owner") {
    return Response.json(
      { error: { code: "forbidden", message: "The owner cannot be removed." } },
      { status: 403 },
    );
  }

  await db
    .update(mailboxMembers)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(mailboxMembers.id, memberId));
  await db.delete(mailboxPermissions).where(eq(mailboxPermissions.memberId, memberId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: actor.id,
    action: "member.removed",
    targetType: "mailbox_member",
    targetId: memberId,
    metadata: { userId: member.userId },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return noContent();
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Member not found." } }, { status: 404 });
}
