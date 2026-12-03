import { and, eq } from "drizzle-orm";
import { drafts } from "@mail/database";
import { draftUpdateSchema, jsonOk, noContent } from "@mail/shared";
import {
  isResponse,
  parseJsonBody,
  requireApiUser,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";

type Ctx = { params: Promise<{ mailboxId: string; draftId: string }> };

export const dynamic = "force-dynamic";

function safeParse(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function findDraft(mailboxId: string, draftId: string, userId: string) {
  const rows = await getDb()
    .select()
    .from(drafts)
    .where(and(eq(drafts.id, draftId), eq(drafts.mailboxId, mailboxId), eq(drafts.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId, draftId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const draft = await findDraft(mailboxId, draftId, user.id);
  if (!draft) return notFound();

  return jsonOk({
    draft: {
      id: draft.id,
      to: safeParse(draft.toJson),
      cc: safeParse(draft.ccJson),
      bcc: safeParse(draft.bccJson),
      subject: draft.subject,
      text: draft.bodyText,
      html: draft.bodyHtml,
      inReplyTo: draft.inReplyTo,
      fromAddressId: draft.fromAddressId,
      updatedAt: draft.updatedAt.toISOString(),
    },
  });
});

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId, draftId } = await params;
  const body = await parseJsonBody(request, draftUpdateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const draft = await findDraft(mailboxId, draftId, user.id);
  if (!draft) return notFound();

  const updates: Partial<typeof drafts.$inferInsert> = { updatedAt: new Date() };
  if (body.data.to !== undefined) updates.toJson = JSON.stringify(body.data.to);
  if (body.data.cc !== undefined) updates.ccJson = JSON.stringify(body.data.cc);
  if (body.data.bcc !== undefined) updates.bccJson = JSON.stringify(body.data.bcc);
  if (body.data.subject !== undefined) updates.subject = body.data.subject;
  if (body.data.text !== undefined) updates.bodyText = body.data.text;
  if (body.data.html !== undefined) updates.bodyHtml = body.data.html;
  if (body.data.inReplyTo !== undefined) updates.inReplyTo = body.data.inReplyTo;
  if (body.data.fromAddressId !== undefined) updates.fromAddressId = body.data.fromAddressId;

  await db.update(drafts).set(updates).where(eq(drafts.id, draftId));
  return jsonOk({ ok: true });
});

export const DELETE = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId, draftId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const draft = await findDraft(mailboxId, draftId, user.id);
  if (!draft) return notFound();

  await db.delete(drafts).where(and(eq(drafts.id, draftId), eq(drafts.userId, user.id)));
  return noContent();
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Draft not found." } }, { status: 404 });
}
