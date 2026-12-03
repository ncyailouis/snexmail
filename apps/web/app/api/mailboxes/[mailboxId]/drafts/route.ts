import { and, desc, eq } from "drizzle-orm";
import { drafts } from "@mail/database";
import { draftCreateSchema, jsonOk, newId } from "@mail/shared";
import {
  isResponse,
  parseJsonBody,
  requireApiUser,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

function encode(value: unknown): string {
  return JSON.stringify(value ?? []);
}

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const rows = await db
    .select()
    .from(drafts)
    .where(and(eq(drafts.mailboxId, mailboxId), eq(drafts.userId, user.id)))
    .orderBy(desc(drafts.updatedAt))
    .limit(100);

  return jsonOk({
    drafts: rows.map((row) => ({
      id: row.id,
      to: safeParse(row.toJson),
      cc: safeParse(row.ccJson),
      bcc: safeParse(row.bccJson),
      subject: row.subject,
      text: row.bodyText,
      html: row.bodyHtml,
      inReplyTo: row.inReplyTo,
      fromAddressId: row.fromAddressId,
      updatedAt: row.updatedAt.toISOString(),
    })),
  });
});

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, draftCreateSchema.omit({ mailboxId: true }));
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const id = newId();
  await db.insert(drafts).values({
    id,
    mailboxId,
    userId: user.id,
    fromAddressId: body.data.fromAddressId ?? null,
    toJson: encode(body.data.to),
    ccJson: encode(body.data.cc),
    bccJson: encode(body.data.bcc),
    subject: body.data.subject ?? "",
    bodyText: body.data.text ?? null,
    bodyHtml: body.data.html ?? null,
    inReplyTo: body.data.inReplyTo ?? null,
  });

  return jsonOk({ id }, { status: 201 });
});

function safeParse(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
