import { and, asc, eq, isNull } from "drizzle-orm";
import { emailAddresses } from "@mail/database";
import {
  addressCreateSchema,
  isEmailAddress,
  jsonOk,
  newId,
  normalizeEmail,
} from "@mail/shared";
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
import { addressBelongsToDomain, requireMailboxAccess } from "@/lib/mailboxes";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const rows = await db
    .select({
      id: emailAddresses.id,
      address: emailAddresses.address,
      displayName: emailAddresses.displayName,
      isPrimary: emailAddresses.isPrimary,
      isActive: emailAddresses.isActive,
      createdAt: emailAddresses.createdAt,
    })
    .from(emailAddresses)
    .where(and(eq(emailAddresses.mailboxId, mailboxId), isNull(emailAddresses.deletedAt)))
    .orderBy(asc(emailAddresses.createdAt));

  return jsonOk({ addresses: rows });
});

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, addressCreateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const address = normalizeEmail(body.data.address);
  if (!isEmailAddress(address) || !addressBelongsToDomain(address)) {
    return jsonError(`Addresses must be valid and on your mail domain.`, 422);
  }

  const existing = await db
    .select({ id: emailAddresses.id })
    .from(emailAddresses)
    .where(eq(emailAddresses.address, address))
    .limit(1);
  if (existing.length > 0) {
    return jsonError("That address is already assigned to a mailbox.", 409);
  }

  const isPrimary = body.data.isPrimary === true;
  if (isPrimary) {
    await db
      .update(emailAddresses)
      .set({ isPrimary: false, updatedAt: new Date() })
      .where(eq(emailAddresses.mailboxId, mailboxId));
  }

  const id = newId();
  await db.insert(emailAddresses).values({
    id,
    mailboxId,
    address,
    displayName: body.data.displayName ?? null,
    isPrimary,
    isActive: true,
  });

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "address.added",
    targetType: "email_address",
    targetId: id,
    metadata: { isPrimary },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ id }, { status: 201 });
});

function jsonError(message: string, status: number): Response {
  return Response.json({ error: { code: status === 409 ? "conflict" : "unprocessable", message } }, { status });
}
