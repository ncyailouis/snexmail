import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { session, user } from "@mail/database";
import { newId, type SessionUser } from "@mail/shared";
import { cookies } from "next/headers";
import { getDb } from "./db";

/**
 * Database-backed sessions.
 *
 * The cookie holds a random opaque token. Only the SHA-256 hash is stored in
 * `session.token`, so a database dump cannot be replayed as live sessions.
 * There is no external auth service involved.
 */

export const SESSION_COOKIE = "snexmail_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface SessionPayload {
  user: SessionUser;
  sessionId: string;
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(
  userId: string,
  context: { ip: string | null; userAgent: string | null },
): Promise<{ token: string; expiresAt: Date; sessionId: string }> {
  const token = randomBytes(32).toString("base64url");
  const sessionId = newId();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  await getDb().insert(session).values({
    id: sessionId,
    token: hashSessionToken(token),
    userId,
    expiresAt,
    ipAddress: context.ip,
    userAgent: context.userAgent,
    createdAt: now,
    updatedAt: now,
  });

  return { token, expiresAt, sessionId };
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const store = await cookies();
  store.set({
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function readSessionUser(): Promise<SessionPayload | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const rows = await getDb()
    .select({
      sessionId: session.id,
      userId: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      image: user.image,
      role: user.role,
      banned: user.banned,
    })
    .from(session)
    .innerJoin(user, eq(session.userId, user.id))
    .where(and(eq(session.token, hashSessionToken(token)), gt(session.expiresAt, new Date())))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  // A banned account loses every active session immediately.
  if (row.banned) {
    await getDb().delete(session).where(eq(session.id, row.sessionId));
    return null;
  }

  return {
    sessionId: row.sessionId,
    user: {
      id: row.userId,
      name: row.name,
      email: row.email,
      emailVerified: row.emailVerified,
      image: row.image,
      role: row.role === "admin" ? "admin" : "user",
    },
  };
}

/** Deletes the session named by the current cookie (logout). */
export async function deleteCurrentSession(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return;
  await getDb()
    .delete(session)
    .where(eq(session.token, hashSessionToken(token)));
}
