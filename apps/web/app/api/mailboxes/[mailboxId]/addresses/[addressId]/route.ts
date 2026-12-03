import { and, eq, isNull } from "drizzle-orm";
import { emailAddresses } from "@mail/database";
import { addressUpdateSchema, jsonOk, noContent } from "@mail/shared";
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

type Ctx = { params: Promise<{ mailboxId: string; addressId: string }> };

export const dynamic = "force-dynamic";

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, addressId } = await params;
  const body = await parseJsonBody(request, addressUpdateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const rows = await db
    .select({ id: emailAddresses.id, isPrimary: emailAddresses.isPrimary })
    .from(emailAddresses)
    .where(
      and(
        eq(emailAddresses.id, addressId),
        eq(emailAddresses.mailboxId, mailboxId),
        isNull(emailAddresses.deletedAt),
      ),
    )
    .limit(1);
  const address = rows[0];
  if (!address) return jsonError("Address not found.", 404);

  if (body.data.isActive === false && address.isPrimary) {
    return jsonError("Choose another primary address before deactivating this one.", 422);
  }

  if (body.data.isPrimary === true) {
    await db
      .update(emailAddresses)
      .set({ isPrimary: false, updatedAt: new Date() })
      .where(eq(emailAddresses.mailboxId, mailboxId));
  }

  const updates: Partial<typeof emailAddresses.$inferInsert> = { updatedAt: new Date() };
  if (body.data.displayName !== undefined) updates.displayName = body.data.displayName;
  if (body.data.isPrimary !== undefined) updates.isPrimary = body.data.isPrimary;
  if (body.data.isActive !== undefined) updates.isActive = body.data.isActive;

  await db.update(emailAddresses).set(updates).where(eq(emailAddresses.id, addressId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "address.updated",
    targetType: "email_address",
    targetId: addressId,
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

  const { mailboxId, addressId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const rows = await db
    .select({ id: emailAddresses.id, isActive: emailAddresses.isActive, isPrimary: emailAddresses.isPrimary })
    .from(emailAddresses)
    .where(and(eq(emailAddresses.id, addressId), eq(emailAddresses.mailboxId, mailboxId)))
    .limit(1);
  const address = rows[0];
  if (!address) return jsonError("Address not found.", 404);

  const active = await db
    .select({ id: emailAddresses.id })
    .from(emailAddresses)
    .where(
      and(
        eq(emailAddresses.mailboxId, mailboxId),
        eq(emailAddresses.isActive, true),
        isNull(emailAddresses.deletedAt),
      ),
    );

  if (active.length <= 1 && address.isActive) {
    return jsonError("A mailbox needs at least one active address.", 422);
  }

  await db
    .update(emailAddresses)
    .set({ isActive: false, isPrimary: false, deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(emailAddresses.id, addressId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "address.removed",
    targetType: "email_address",
    targetId: addressId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return noContent();
});

function jsonError(message: string, status: number): Response {
  return Response.json({ error: { code: status === 404 ? "not_found" : "unprocessable", message } }, { status });
}
