import { and, desc, eq } from "drizzle-orm";
import { messages, spamReports } from "@mail/database";
import { jsonOk, newId, spamReportSchema } from "@mail/shared";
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
    .select()
    .from(spamReports)
    .where(eq(spamReports.mailboxId, mailboxId))
    .orderBy(desc(spamReports.createdAt))
    .limit(100);

  return jsonOk({
    reports: rows.map((row) => ({
      id: row.id,
      messageId: row.messageId,
      reason: row.reason,
      detail: row.detail,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
    })),
  });
});

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, spamReportSchema);
  if (!body.ok) return body.response;
  const data = body.data;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const messageRows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, data.messageId), eq(messages.mailboxId, mailboxId)))
    .limit(1);
  if (messageRows.length === 0) {
    return Response.json({ error: { code: "not_found", message: "Message not found." } }, { status: 404 });
  }

  const id = newId();
  await db.insert(spamReports).values({
    id,
    mailboxId,
    messageId: data.messageId,
    reportedBy: user.id,
    reason: data.reason,
    detail: data.detail ?? null,
    status: "open",
  });

  const spamFolderId = await findFolderByKind(db, mailboxId, "spam");
  if (spamFolderId) {
    await db
      .update(messages)
      .set({ folderId: spamFolderId, updatedAt: new Date() })
      .where(and(eq(messages.id, data.messageId), eq(messages.mailboxId, mailboxId)));
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "spam.reported",
    targetType: "message",
    targetId: data.messageId,
    metadata: { reason: data.reason },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ id }, { status: 201 });
});
