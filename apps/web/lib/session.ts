import { redirect } from "next/navigation";
import type { SessionUser } from "@mail/shared";
import { readSessionUser, type SessionPayload } from "./auth-session";

/**
 * Session helpers shared by server components and route handlers.
 *
 * Authentication is entirely database-backed: `readSessionUser` hashes the
 * cookie token and joins `session` with `user`.
 */

export type { SessionPayload };

export async function readSession(): Promise<SessionPayload | null> {
  return readSessionUser();
}

/** Server components: redirect to the login page when unauthenticated. */
export async function requireSession(): Promise<SessionPayload> {
  const session = await readSession();
  if (!session) redirect("/login");
  return session;
}

export async function requirePageAdmin(): Promise<SessionPayload> {
  const session = await requireSession();
  if (session.user.role !== "admin") redirect("/mail");
  return session;
}

export type { SessionUser };
