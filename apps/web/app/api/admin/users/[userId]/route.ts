import { eq } from "drizzle-orm";
import { user } from "@mail/database";
import { jsonOk, passwordSchema } from "@mail/shared";
import { z } from "zod";
import {
  isResponse,
  parseJsonBody,
  requestMeta,
  requireJsonSameOrigin,
  requirePlatformAdmin,
  withApi,
} from "@/lib/api";
import { recordAudit } from "@/lib/audit";
import { resetUserPassword } from "@/lib/admin";
import { getDb } from "@/lib/db";

type Ctx = { params: Promise<{ userId: string }> };

export const dynamic = "force-dynamic";

const updateSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    role: z.enum(["user", "admin"]).optional(),
    password: passwordSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes supplied" });

export const PATCH = withApi<Ctx>(async (request, { params }) => {
  const admin = await requirePlatformAdmin();
  if (isResponse(admin)) return admin;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { userId } = await params;
  const body = await parseJsonBody(request, updateSchema);
  if (!body.ok) return body.response;

  if (body.data.role && userId === admin.id) {
    return Response.json(
      { error: { code: "unprocessable", message: "You cannot change your own platform role." } },
      { status: 422 },
    );
  }

  const db = getDb();
  const existing = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (existing.length === 0) {
    return Response.json({ error: { code: "not_found", message: "Account not found." } }, { status: 404 });
  }

  if (body.data.name || body.data.role) {
    await db
      .update(user)
      .set({
        name: body.data.name,
        role: body.data.role,
        updatedAt: new Date(),
      })
      .where(eq(user.id, userId));
  }

  if (body.data.password) {
    const result = await resetUserPassword(db, userId, body.data.password);
    if (!result.ok) {
      return Response.json(
        { error: { code: "unprocessable", message: result.message } },
        { status: result.status },
      );
    }
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId: null,
    actorId: admin.id,
    action: body.data.password ? "admin.password_reset" : "admin.user_updated",
    targetType: "user",
    targetId: userId,
    metadata: {
      fields: Object.keys(body.data).filter((key) => key !== "password"),
      passwordChanged: Boolean(body.data.password),
    },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ ok: true });
});
