import { and, desc, eq, lt } from "drizzle-orm";
import { emailEvents, messages } from "@mail/database";
import { jsonOk } from "@mail/shared";
import { isResponse, requireApiUser, withApi } from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

export const GET = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const url = new URL(request.url);
  const limitParam = Number(url.searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 200) : 50;
  const beforeRaw = url.searchParams.get("before");
  const before = beforeRaw ? new Date(beforeRaw) : null;
  const messageId = url.searchParams.get("messageId");

  const conditions = [eq(messages.mailboxId, mailboxId)];
  if (before && Number.isFinite(before.getTime())) {
    conditions.push(lt(emailEvents.occurredAt, before));
  }
  if (messageId) conditions.push(eq(emailEvents.messageId, messageId));

  const rows = await db
    .select({
      id: emailEvents.id,
      messageId: emailEvents.messageId,
      referenceId: emailEvents.referenceId,
      eventType: emailEvents.eventType,
      recipient: emailEvents.recipient,
      occurredAt: emailEvents.occurredAt,
    })
    .from(emailEvents)
    .innerJoin(messages, eq(emailEvents.messageId, messages.id))
    .where(and(...conditions))
    .orderBy(desc(emailEvents.occurredAt))
    .limit(limit);

  return jsonOk({
    events: rows.map((row) => ({
      id: row.id,
      messageId: row.messageId,
      referenceId: row.referenceId,
      eventType: row.eventType,
      recipient: row.recipient,
      occurredAt: row.occurredAt.toISOString(),
    })),
    nextBefore: rows.length === limit ? rows[rows.length - 1]?.occurredAt.toISOString() ?? null : null,
  });
});
