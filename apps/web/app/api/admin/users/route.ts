import { asc, eq, isNull } from "drizzle-orm";
import { mailboxMembers, mailboxes, user } from "@mail/database";
import {
  emailSchema,
  jsonOk,
  passwordSchema,
  uuidSchema,
} from "@mail/shared";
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
import { provisionUser } from "@/lib/admin";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: emailSchema,
  password: passwordSchema,
  role: z.enum(["user", "admin"]).default("user"),
  mailboxId: uuidSchema.optional(),
  mailboxRole: z.enum(["admin", "member", "readonly"]).default("member"),
});

export const GET = withApi(async () => {
  const admin = await requirePlatformAdmin();
  if (isResponse(admin)) return admin;

  const db = getDb();
  const users = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      banned: user.banned,
      createdAt: user.createdAt,
    })
    .from(user)
    .orderBy(asc(user.createdAt));

  const memberships = await db
    .select({
      userId: mailboxMembers.userId,
      memberId: mailboxMembers.id,
      role: mailboxMembers.role,
      mailboxId: mailboxes.id,
      mailboxName: mailboxes.name,
    })
    .from(mailboxMembers)
    .innerJoin(mailboxes, eq(mailboxMembers.mailboxId, mailboxes.id))
    .where(isNull(mailboxMembers.deletedAt));

  return jsonOk({
    users: users.map((entry) => ({
      ...entry,
      createdAt: entry.createdAt.toISOString(),
      memberships: memberships
        .filter((membership) => membership.userId === entry.id)
        .map((membership) => ({
          memberId: membership.memberId,
          mailboxId: membership.mailboxId,
          mailboxName: membership.mailboxName,
          role: membership.role,
        })),
    })),
  });
});

export const POST = withApi(async (request) => {
  const admin = await requirePlatformAdmin();
  if (isResponse(admin)) return admin;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const body = await parseJsonBody(request, createSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const result = await provisionUser(db, {
    name: body.data.name,
    email: body.data.email,
    password: body.data.password,
    role: body.data.role,
    mailboxId: body.data.mailboxId ?? null,
    mailboxRole: body.data.mailboxRole,
    invitedBy: admin.id,
  });

  if (!result.ok) {
    return Response.json(
      { error: { code: result.status === 409 ? "conflict" : result.status === 404 ? "not_found" : "unprocessable", message: result.message } },
      { status: result.status },
    );
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId: body.data.mailboxId ?? null,
    actorId: admin.id,
    action: "admin.user_created",
    targetType: "user",
    targetId: result.userId,
    metadata: {
      email: body.data.email,
      role: body.data.role,
      mailboxId: body.data.mailboxId ?? null,
      mailboxRole: body.data.mailboxId ? body.data.mailboxRole : null,
    },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ userId: result.userId }, { status: 201 });
});
