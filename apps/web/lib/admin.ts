import { and, eq, isNull } from "drizzle-orm";
import { type BatchItem } from "drizzle-orm/batch";
import {
  account,
  emailAddresses,
  mailboxMembers,
  mailboxes,
  session,
  user,
  type Database,
} from "@mail/database";
import { hashPassword } from "./password";
import {
  isEmailAddress,
  newId,
  normalizeEmail,
  passwordSchema,
} from "@mail/shared";
import { serverEnv } from "./env";

/**
 * Administrator-provisioned accounts.
 *
 * This private deployment has no public registration: an administrator creates
 * the email/password pair and optionally grants access to a mailbox. The
 * credential account row uses the layout Better Auth expects
 * (`providerId = "credential"`, `accountId = user.id`), so normal sign-in works.
 */

export type ProvisionedMailboxRole = "admin" | "member" | "readonly";

export interface ProvisionUserInput {
  name: string;
  email: string;
  password: string;
  role: "user" | "admin";
  mailboxId?: string | null;
  mailboxRole?: ProvisionedMailboxRole;
  invitedBy: string;
}

export type ProvisionUserResult =
  | { ok: true; userId: string }
  | { ok: false; status: number; message: string };

export async function provisionUser(
  db: Database,
  input: ProvisionUserInput,
): Promise<ProvisionUserResult> {
  const name = input.name.trim();
  const email = normalizeEmail(input.email);

  if (name.length < 2 || name.length > 80) {
    return { ok: false, status: 422, message: "Enter a name between 2 and 80 characters." };
  }
  if (!isEmailAddress(email)) {
    return { ok: false, status: 422, message: "Enter a valid email address." };
  }
  const password = passwordSchema.safeParse(input.password);
  if (!password.success) {
    return {
      ok: false,
      status: 422,
      message: password.error.issues[0]?.message ?? "Password does not meet the requirements.",
    };
  }

  const existing = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  if (existing.length > 0) {
    return { ok: false, status: 409, message: "An account with that email already exists." };
  }

  if (input.mailboxId) {
    const mailbox = await db
      .select({ id: mailboxes.id })
      .from(mailboxes)
      .where(and(eq(mailboxes.id, input.mailboxId), isNull(mailboxes.deletedAt)))
      .limit(1);
    if (mailbox.length === 0) {
      return { ok: false, status: 404, message: "Mailbox not found." };
    }
  }

  const userId = newId();
  const passwordHash = await hashPassword(password.data);

  const statements: BatchItem<"sqlite">[] = [
    db.insert(user).values({
      id: userId,
      name,
      email,
      emailVerified: true,
      image: null,
      role: input.role,
      banned: false,
    }),
    db.insert(account).values({
      id: newId(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: passwordHash,
    }),
  ];

  if (input.mailboxId) {
    statements.push(
      db.insert(mailboxMembers).values({
        id: newId(),
        mailboxId: input.mailboxId,
        userId,
        role: input.mailboxRole ?? "member",
        invitedBy: input.invitedBy,
      }),
    );

    // When the login address is on the company mail domain, also provision it
    // as an address on that mailbox. This is the "admin creates the email
    // address and password" flow: inbound mail to it lands in the shared box.
    const env = serverEnv();
    if (email.endsWith(`@${env.mailDomain}`)) {
      const taken = await db
        .select({ id: emailAddresses.id })
        .from(emailAddresses)
        .where(eq(emailAddresses.address, email))
        .limit(1);
      if (taken.length === 0) {
        statements.push(
          db.insert(emailAddresses).values({
            id: newId(),
            mailboxId: input.mailboxId,
            address: email,
            displayName: name,
            isPrimary: false,
            isActive: true,
          }),
        );
      }
    }
  }

  try {
    const [first, ...rest] = statements;
    if (!first) throw new Error("provisioning produced no statements");
    await db.batch([first, ...rest]);
  } catch (error) {
    return {
      ok: false,
      status: 500,
      message:
        error instanceof Error
          ? `Could not create the account: ${error.message}`
          : "Could not create the account.",
    };
  }

  return { ok: true, userId };
}

export async function resetUserPassword(
  db: Database,
  userId: string,
  newPassword: string,
): Promise<ProvisionUserResult> {
  const parsed = passwordSchema.safeParse(newPassword);
  if (!parsed.success) {
    return {
      ok: false,
      status: 422,
      message: parsed.error.issues[0]?.message ?? "Password does not meet the requirements.",
    };
  }

  const existing = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (existing.length === 0) {
    return { ok: false, status: 404, message: "Account not found." };
  }

  const hash = await hashPassword(parsed.data);
  const credential = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "credential")))
    .limit(1);

  if (credential[0]) {
    await db
      .update(account)
      .set({ password: hash, updatedAt: new Date() })
      .where(eq(account.id, credential[0].id));
  } else {
    await db.insert(account).values({
      id: newId(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: hash,
    });
  }

  // Force a fresh sign-in everywhere after an administrative reset.
  await db.delete(session).where(eq(session.userId, userId));

  return { ok: true, userId };
}
