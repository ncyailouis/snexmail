import { and, desc, eq, lt } from "drizzle-orm";
import { auditLogs } from "@mail/database";
import { jsonOk } from "@mail/shared";
import { isResponse, requireApiUser, withApi } from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

function parseMetadata(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

export const GET = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const url = new URL(request.url);
  const limitParam = Number(url.searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 200) : 50;
  const beforeRaw = url.searchParams.get("before");
  const before = beforeRaw ? new Date(beforeRaw) : null;

  const conditions = [eq(auditLogs.mailboxId, mailboxId)];
  if (before && Number.isFinite(before.getTime())) {
    conditions.push(lt(auditLogs.createdAt, before));
  }

  const rows = await db
    .select()
    .from(auditLogs)
    .where(and(...conditions))
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);

  return jsonOk({
    logs: rows.map((row) => ({
      id: row.id,
      action: row.action,
      actorId: row.actorId,
      targetType: row.targetType,
      targetId: row.targetId,
      metadata: parseMetadata(row.metadata),
      ip: row.ip,
      createdAt: row.createdAt.toISOString(),
    })),
    nextBefore:
      rows.length === limit ? rows[rows.length - 1]?.createdAt.toISOString() ?? null : null,
  });
});
