import { and, eq, isNull } from "drizzle-orm";
import { labels, messageLabels } from "@mail/database";
import { jsonOk, labelUpdateSchema, noContent } from "@mail/shared";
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

type Ctx = { params: Promise<{ mailboxId: string; labelId: string }> };

export const dynamic = "force-dynamic";

async function findLabel(mailboxId: string, labelId: string) {
  const rows = await getDb()
    .select({ id: labels.id })
    .from(labels)
    .where(
      and(eq(labels.id, labelId), eq(labels.mailboxId, mailboxId), isNull(labels.deletedAt)),
    )
    .limit(1);
  return rows[0] ?? null;
}

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, labelId } = await params;
  const body = await parseJsonBody(request, labelUpdateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  if (!(await findLabel(mailboxId, labelId))) return notFound();

  await db
    .update(labels)
    .set({
      name: body.data.name,
      color: body.data.color,
      updatedAt: new Date(),
    })
    .where(eq(labels.id, labelId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "label.updated",
    targetType: "label",
    targetId: labelId,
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

  const { mailboxId, labelId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  if (!(await findLabel(mailboxId, labelId))) return notFound();

  await db.delete(messageLabels).where(eq(messageLabels.labelId, labelId));
  await db
    .update(labels)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(labels.id, labelId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "label.deleted",
    targetType: "label",
    targetId: labelId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return noContent();
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Label not found." } }, { status: 404 });
}
