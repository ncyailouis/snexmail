import { and, eq } from "drizzle-orm";
import { messages } from "@mail/database";
import { isResponse, requireApiUser, withApi } from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";
import { getObject } from "@/lib/r2";

type Ctx = { params: Promise<{ mailboxId: string; messageId: string }> };

export const dynamic = "force-dynamic";

export const GET = withApi<Ctx>(async (_request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId, messageId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const rows = await db
    .select({ rawR2Key: messages.rawR2Key, messageIdHeader: messages.messageIdHeader })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.mailboxId, mailboxId)))
    .limit(1);

  const rawKey = rows[0]?.rawR2Key;
  if (!rawKey) return notFound();

  const object = await getObject(rawKey);
  if (!object.ok || !object.body) return notFound();

  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "message/rfc822",
      "content-disposition": `attachment; filename="message-${messageId}.eml"`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
});

function notFound(): Response {
  return Response.json({ error: { code: "not_found", message: "Raw message not found." } }, { status: 404 });
}
