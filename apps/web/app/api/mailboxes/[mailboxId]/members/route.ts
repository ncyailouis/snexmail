import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { emailAddresses, mailboxMembers, mailboxPermissions, user } from "@mail/database";
import { jsonOk, memberInviteSchema, newId, normalizeEmail } from "@mail/shared";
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
  const actor = await requireApiUser();
  if (isResponse(actor)) return actor;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, actor.id, mailboxId);
  if (!access.ok) return access.response;

  const rows = await db
    .select({
      id: mailboxMembers.id,
      userId: mailboxMembers.userId,
      role: mailboxMembers.role,
      createdAt: mailboxMembers.createdAt,
      name: user.name,
      email: user.email,
    })
    .from(mailboxMembers)
    .innerJoin(user, eq(mailboxMembers.userId, user.id))
    .where(and(eq(mailboxMembers.mailboxId, mailboxId), isNull(mailboxMembers.deletedAt)))
    .orderBy(asc(mailboxMembers.createdAt));

  const permissions =
    rows.length > 0
      ? await db
          .select({
            memberId: mailboxPermissions.memberId,
            permission: mailboxPermissions.permission,
          })
          .from(mailboxPermissions)
          .where(
            inArray(
              mailboxPermissions.memberId,
              rows.map((row) => row.id),
            ),
          )
      : [];

  return jsonOk({
    members: rows.map((row) => ({
      ...row,
      permissions: permissions
        .filter((entry) => entry.memberId === row.id)
        .map((entry) => entry.permission),
    })),
  });
});

export const POST = withApi<Ctx>(async (request, { params }) => {
  const actor = await requireApiUser();
  if (isResponse(actor)) return actor;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, memberInviteSchema);
  if (!body.ok) return body.response;

  if (body.data.role === "owner") {
    return jsonError("A mailbox can only have one owner.", 422);
  }

  const db = getDb();
  const access = await requireMailboxAccess(db, actor.id, mailboxId, "manage_members");
  if (!access.ok) return access.response;

  const targetRows = await db
    .select({ id: user.id, email: user.email, name: user.name })
    .from(user)
    .where(eq(user.email, normalizeEmail(body.data.email)))
    .limit(1);
  const target = targetRows[0];
  if (!target) {
    return jsonError("That person needs a SNexMail account before they can be added.", 404);
  }

  const existing = await db
    .select({ id: mailboxMembers.id, deletedAt: mailboxMembers.deletedAt })
    .from(mailboxMembers)
    .where(and(eq(mailboxMembers.mailboxId, mailboxId), eq(mailboxMembers.userId, target.id)))
    .limit(1);

  const memberId = existing[0]?.id ?? newId();
  if (existing[0] && !existing[0].deletedAt) {
    return jsonError("That person is already a member of this mailbox.", 409);
  }

  if (existing[0] && existing[0].deletedAt) {
    await db
      .update(mailboxMembers)
      .set({ role: body.data.role, deletedAt: null, invitedBy: actor.id, updatedAt: new Date() })
      .where(eq(mailboxMembers.id, memberId));
  } else {
    await db.insert(mailboxMembers).values({
      id: memberId,
      mailboxId,
      userId: target.id,
      role: body.data.role,
      invitedBy: actor.id,
    });
  }

  if (body.data.permissions?.length) {
    await db.insert(mailboxPermissions).values(
      body.data.permissions.map((permission) => ({
        id: newId(),
        memberId,
        permission,
      })),
    );
  }

  // Provision the member's company address on this mailbox when it is free.
  // This keeps "add a member" and "give them an email address" one step.
  if (addressBelongsToDomain(target.email)) {
    const address = normalizeEmail(target.email);
    const taken = await db
      .select({ id: emailAddresses.id })
      .from(emailAddresses)
      .where(eq(emailAddresses.address, address))
      .limit(1);
    if (taken.length === 0) {
      await db.insert(emailAddresses).values({
        id: newId(),
        mailboxId,
        address,
        displayName: target.name,
        isPrimary: false,
        isActive: true,
      });
    }
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: actor.id,
    action: "member.added",
    targetType: "mailbox_member",
    targetId: memberId,
    metadata: { role: body.data.role, userId: target.id },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ memberId }, { status: 201 });
});

function jsonError(message: string, status: number): Response {
  const code = status === 404 ? "not_found" : status === 409 ? "conflict" : "unprocessable";
  return Response.json({ error: { code, message } }, { status });
}
