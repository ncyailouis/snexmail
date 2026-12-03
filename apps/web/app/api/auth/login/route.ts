import { and, eq } from "drizzle-orm";
import { account, user } from "@mail/database";
import { emailSchema, jsonOk, normalizeEmail } from "@mail/shared";
import { z } from "zod";
import {
  parseJsonBody,
  requestMeta,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { recordAudit } from "@/lib/audit";
import { createSession, setSessionCookie } from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { verifyPassword } from "@/lib/password";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
} from "@/lib/login-rate-limit";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

export const POST = withApi(async (request) => {
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const body = await parseJsonBody(request, loginSchema);
  if (!body.ok) return body.response;

  const email = normalizeEmail(body.data.email);
  const meta = requestMeta(request);
  const limitKey = `${meta.ip ?? "unknown"}:${email}`;
  const limit = checkLoginRateLimit(limitKey);
  if (!limit.allowed) {
    return Response.json(
      { error: { code: "rate_limited", message: "Too many attempts. Try again shortly." } },
      {
        status: 429,
        headers: {
          "cache-control": "no-store",
          "retry-after": String(limit.retryAfterSeconds),
        },
      },
    );
  }

  const db = getDb();
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      image: user.image,
      role: user.role,
      banned: user.banned,
      password: account.password,
    })
    .from(user)
    .leftJoin(
      account,
      and(eq(account.userId, user.id), eq(account.providerId, "credential")),
    )
    .where(eq(user.email, email))
    .limit(1);

  const row = rows[0];
  const valid = row?.password ? await verifyPassword(row.password, body.data.password) : false;

  if (!row || !valid) {
    recordLoginFailure(limitKey);
    return Response.json(
      { error: { code: "unauthorized", message: "Invalid email or password." } },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  if (row.banned) {
    recordLoginFailure(limitKey);
    return Response.json(
      { error: { code: "forbidden", message: "This account has been disabled." } },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  if (!row.emailVerified) {
    return Response.json(
      {
        error: {
          code: "forbidden",
          message: "This account has not been activated. Contact your administrator.",
        },
      },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  clearLoginFailures(limitKey);
  const created = await createSession(row.id, { ip: meta.ip, userAgent: meta.userAgent });
  await setSessionCookie(created.token, created.expiresAt);

  await recordAudit(db, {
    mailboxId: null,
    actorId: row.id,
    action: "auth.login",
    targetType: "user",
    targetId: row.id,
    metadata: { method: "password" },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({
    user: {
      id: row.id,
      name: row.name,
      email: row.email,
      emailVerified: row.emailVerified,
      image: row.image,
      role: row.role === "admin" ? "admin" : "user",
    },
  });
});
