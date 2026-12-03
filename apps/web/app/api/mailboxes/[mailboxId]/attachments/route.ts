import { jsonOk, newId } from "@mail/shared";
import { z } from "zod";
import {
  isResponse,
  parseJsonBody,
  requireApiUser,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";
import { outboxKey } from "@/lib/attachments";
import { createUploadUrl } from "@/lib/r2";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

const uploadSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().max(200).optional(),
  sizeBytes: z.number().int().min(1).max(15 * 1024 * 1024),
});

/**
 * Returns a short-lived signed PUT URL for a direct browser-to-R2 upload.
 * The object key is generated server-side and scoped to the mailbox.
 */
export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, uploadSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const key = outboxKey(mailboxId, newId());
  const signed = await createUploadUrl(key, {
    expiresInSeconds: 900,
    contentType: body.data.contentType,
  });

  return jsonOk({
    key,
    uploadUrl: signed.url,
    method: "PUT",
    expiresIn: signed.expiresIn,
    filename: body.data.filename,
    contentType: body.data.contentType ?? "application/octet-stream",
  });
});
