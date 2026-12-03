import { noContent } from "@mail/shared";
import {
  isResponse,
  requestMeta,
  requireApiUser,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { recordAudit } from "@/lib/audit";
import { clearSessionCookie, deleteCurrentSession } from "@/lib/auth-session";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export const POST = withApi(async (request) => {
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const user = await requireApiUser();
  if (!isResponse(user)) {
    const meta = requestMeta(request);
    await recordAudit(getDb(), {
      mailboxId: null,
      actorId: user.id,
      action: "auth.logout",
      targetType: "user",
      targetId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  await deleteCurrentSession();
  await clearSessionCookie();
  return noContent();
});
