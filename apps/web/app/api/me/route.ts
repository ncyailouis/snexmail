import { jsonOk } from "@mail/shared";
import { isResponse, requireApiUser, withApi } from "@/lib/api";
import { getDb } from "@/lib/db";
import { listMailboxesForUser } from "@/lib/mailboxes";

export const dynamic = "force-dynamic";

export const GET = withApi(async () => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const mailboxes = await listMailboxesForUser(getDb(), user.id);
  return jsonOk({ user, mailboxes });
});
