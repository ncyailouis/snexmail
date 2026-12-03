import { jsonOk, messageListSchema } from "@mail/shared";
import { isResponse, parseQuery, requireApiUser, withApi } from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";
import { countMessages, listMessages } from "@/lib/messages";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

const querySchema = messageListSchema.omit({ mailboxId: true });

export const GET = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const parsed = parseQuery(new URL(request.url), querySchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const page = await listMessages(db, mailboxId, parsed.data);
  const total = await countMessages(db, mailboxId, parsed.data);

  return jsonOk({ ...page, total });
});
