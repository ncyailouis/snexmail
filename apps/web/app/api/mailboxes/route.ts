import { jsonOk, mailboxCreateSchema } from "@mail/shared";
import { isResponse, parseJsonBody, requestMeta, requireApiUser, requireJsonSameOrigin, withApi } from "@/lib/api";
import { recordAudit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { createMailbox, listMailboxesForUser } from "@/lib/mailboxes";

export const dynamic = "force-dynamic";

export const GET = withApi(async () => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const mailboxes = await listMailboxesForUser(getDb(), user.id);
  return jsonOk({ mailboxes });
});

export const POST = withApi(async (request) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  if (user.role !== "admin") {
    return Response.json(
      { error: { code: "forbidden", message: "Only an administrator can create mailboxes." } },
      { status: 403 },
    );
  }
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const body = await parseJsonBody(request, mailboxCreateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const result = await createMailbox(db, {
    name: body.data.name,
    slug: body.data.slug,
    ownerId: user.id,
  });
  if (!result.ok) return result.response;

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId: result.mailboxId,
    actorId: user.id,
    action: "mailbox.created",
    targetType: "mailbox",
    targetId: result.mailboxId,
    metadata: { slug: body.data.slug },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ mailboxId: result.mailboxId }, { status: 201 });
});
