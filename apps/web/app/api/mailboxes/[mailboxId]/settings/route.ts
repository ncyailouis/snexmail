import { eq } from "drizzle-orm";
import { mailboxSettings } from "@mail/database";
import { jsonOk, newId, settingsUpdateSchema } from "@mail/shared";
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

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

const DEFAULTS = {
  signatureHtml: null,
  autoReplyEnabled: false,
  autoReplySubject: null,
  autoReplyBody: null,
  retentionDays: 0,
  defaultFolderKind: "inbox",
} as const;

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const rows = await db
    .select()
    .from(mailboxSettings)
    .where(eq(mailboxSettings.mailboxId, mailboxId))
    .limit(1);

  const row = rows[0];
  if (!row) return jsonOk({ settings: DEFAULTS });

  return jsonOk({
    settings: {
      signatureHtml: row.signatureHtml,
      autoReplyEnabled: row.autoReplyEnabled,
      autoReplySubject: row.autoReplySubject,
      autoReplyBody: row.autoReplyBody,
      retentionDays: row.retentionDays,
      defaultFolderKind: row.defaultFolderKind,
    },
  });
});

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, settingsUpdateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const updates: Record<string, unknown> = {};
  for (const key of [
    "signatureHtml",
    "autoReplyEnabled",
    "autoReplySubject",
    "autoReplyBody",
    "retentionDays",
    "defaultFolderKind",
  ] as const) {
    if (body.data[key] !== undefined) updates[key] = body.data[key];
  }

  if (Object.keys(updates).length > 0) {
    await db
      .insert(mailboxSettings)
      .values({
        id: newId(),
        mailboxId,
        ...updates,
      })
      .onConflictDoUpdate({
        target: mailboxSettings.mailboxId,
        set: { ...updates, updatedAt: new Date() },
      });
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "settings.updated",
    targetType: "mailbox_settings",
    targetId: mailboxId,
    metadata: { fields: Object.keys(updates) },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ ok: true });
});
