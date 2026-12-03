import { bulkActionSchema, jsonOk } from "@mail/shared";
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
import { applyBulkAction } from "@/lib/messages";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, bulkActionSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const affected = await applyBulkAction(db, mailboxId, body.data.messageIds, body.data.action);

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: `message.bulk_${body.data.action}`,
    targetType: "message",
    metadata: { count: affected },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ affected });
});
