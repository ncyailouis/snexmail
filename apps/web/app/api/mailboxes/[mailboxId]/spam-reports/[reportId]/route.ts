import { and, eq } from "drizzle-orm";
import { spamReports } from "@mail/database";
import { jsonOk } from "@mail/shared";
import { z } from "zod";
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

type Ctx = { params: Promise<{ mailboxId: string; reportId: string }> };

export const dynamic = "force-dynamic";

const updateSchema = z.object({
  status: z.enum(["open", "reviewing", "resolved", "dismissed"]),
});

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, reportId } = await params;
  const body = await parseJsonBody(request, updateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const rows = await db
    .select({ id: spamReports.id })
    .from(spamReports)
    .where(and(eq(spamReports.id, reportId), eq(spamReports.mailboxId, mailboxId)))
    .limit(1);
  if (rows.length === 0) {
    return Response.json({ error: { code: "not_found", message: "Report not found." } }, { status: 404 });
  }

  await db
    .update(spamReports)
    .set({
      status: body.data.status,
      resolvedAt: body.data.status === "resolved" || body.data.status === "dismissed" ? new Date() : null,
    })
    .where(eq(spamReports.id, reportId));

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "spam.report_updated",
    targetType: "spam_report",
    targetId: reportId,
    metadata: { status: body.data.status },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ ok: true });
});
