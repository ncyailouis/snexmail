import { and, eq, isNull } from "drizzle-orm";
import { contacts } from "@mail/database";
import { contactUpdateSchema, jsonOk, noContent, normalizeEmail } from "@mail/shared";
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

type Ctx = { params: Promise<{ mailboxId: string; contactId: string }> };

export const dynamic = "force-dynamic";

async function findContact(mailboxId: string, contactId: string) {
  const rows = await getDb()
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.id, contactId),
        eq(contacts.mailboxId, mailboxId),
        isNull(contacts.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, contactId } = await params;
  const body = await parseJsonBody(request, contactUpdateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;
  if (!(await findContact(mailboxId, contactId))) return notFound();

  const updates: Partial<typeof contacts.$inferInsert> = { updatedAt: new Date() };
  if (body.data.name !== undefined) updates.name = body.data.name;
  if (body.data.email !== undefined) updates.email = normalizeEmail(body.data.email);
  if (body.data.notes !== undefined) updates.notes = body.data.notes;

  await db.update(contacts).set(updates).where(eq(contacts.id, contactId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "contact.updated",
    targetType: "contact",
    targetId: contactId,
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

  const { mailboxId, contactId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;
  if (!(await findContact(mailboxId, contactId))) return notFound();

  await db
    .update(contacts)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(contacts.id, contactId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "contact.deleted",
    targetType: "contact",
    targetId: contactId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return noContent();
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Contact not found." } }, { status: 404 });
}
