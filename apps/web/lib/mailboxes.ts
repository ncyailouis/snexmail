import {
  and,
  count,
  eq,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import {
  emailAddresses,
  folders,
  mailboxMembers,
  mailboxPermissions,
  mailboxSettings,
  mailboxes,
  messages,
  type Database,
} from "@mail/database";
import {
  DEFAULT_MAILBOX_QUOTA_MESSAGES,
  ERROR_CODES,
  FOLDER_KIND_LABELS,
  SYSTEM_FOLDER_KINDS,
  SYSTEM_FOLDER_SORT_ORDER,
  apiError,
  newId,
  normalizeEmail,
  type MailboxAccess,
  type MailboxPermission,
  type MailboxRole,
  type MailboxSummary,
} from "@mail/shared";
import { serverEnv } from "./env";

/**
 * Mailbox access control and provisioning.
 *
 * A platform user may belong to several mailboxes with different roles. Role
 * defaults are unioned with explicit `mailbox_permissions` rows so an owner can
 * grant one extra capability without changing the role.
 */

const ROLE_PERMISSIONS: Record<MailboxRole, MailboxPermission[]> = {
  owner: ["read", "send", "manage_mailbox", "manage_members"],
  admin: ["read", "send", "manage_mailbox", "manage_members"],
  member: ["read", "send"],
  readonly: ["read"],
};

export function permissionsForRole(role: MailboxRole): MailboxPermission[] {
  return [...ROLE_PERMISSIONS[role]];
}

export function hasPermission(access: MailboxAccess, permission: MailboxPermission): boolean {
  return access.permissions.includes(permission);
}

export type AccessResult =
  | { ok: true; access: MailboxAccess }
  | { ok: false; response: Response };

/**
 * Resolves membership in one round trip (member + mailbox) and then loads any
 * explicit permissions. Returns 404 rather than 403 for missing membership so a
 * mailbox id cannot be probed.
 */
export async function requireMailboxAccess(
  db: Database,
  userId: string,
  mailboxId: string,
  permission?: MailboxPermission,
): Promise<AccessResult> {
  const rows = await db
    .select({
      mailboxId: mailboxes.id,
      name: mailboxes.name,
      slug: mailboxes.slug,
      ownerId: mailboxes.ownerId,
      memberId: mailboxMembers.id,
      role: mailboxMembers.role,
    })
    .from(mailboxes)
    .leftJoin(
      mailboxMembers,
      and(
        eq(mailboxMembers.mailboxId, mailboxes.id),
        eq(mailboxMembers.userId, userId),
        isNull(mailboxMembers.deletedAt),
      ),
    )
    .where(and(eq(mailboxes.id, mailboxId), isNull(mailboxes.deletedAt)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return {
      ok: false,
      response: apiError({ code: ERROR_CODES.notFound, message: "Mailbox not found." }),
    };
  }

  const isOwner = row.ownerId === userId;
  if (!row.memberId && !isOwner) {
    return {
      ok: false,
      response: apiError({ code: ERROR_CODES.notFound, message: "Mailbox not found." }),
    };
  }

  const role: MailboxRole = isOwner ? "owner" : (row.role ?? "member");
  const granted = permissionsForRole(role);

  if (row.memberId) {
    const explicit = await db
      .select({ permission: mailboxPermissions.permission })
      .from(mailboxPermissions)
      .where(eq(mailboxPermissions.memberId, row.memberId));
    for (const entry of explicit) {
      if (!granted.includes(entry.permission)) granted.push(entry.permission);
    }
  }

  const access: MailboxAccess = {
    mailbox: { id: row.mailboxId, name: row.name, slug: row.slug, ownerId: row.ownerId },
    role,
    permissions: granted,
  };

  if (permission && !granted.includes(permission)) {
    return {
      ok: false,
      response: apiError({
        code: ERROR_CODES.forbidden,
        message: "You do not have permission to do that in this mailbox.",
      }),
    };
  }

  return { ok: true, access };
}

export async function listMailboxesForUser(
  db: Database,
  userId: string,
): Promise<MailboxSummary[]> {
  const memberships = await db
    .select({
      mailboxId: mailboxes.id,
      name: mailboxes.name,
      slug: mailboxes.slug,
      memberId: mailboxMembers.id,
      role: mailboxMembers.role,
      ownerId: mailboxes.ownerId,
    })
    .from(mailboxes)
    .innerJoin(
      mailboxMembers,
      and(
        eq(mailboxMembers.mailboxId, mailboxes.id),
        eq(mailboxMembers.userId, userId),
        isNull(mailboxMembers.deletedAt),
      ),
    )
    .where(isNull(mailboxes.deletedAt))
    .orderBy(mailboxes.createdAt);

  if (memberships.length === 0) return [];

  const ids = memberships.map((row) => row.mailboxId);

  const addresses = await db
    .select({
      id: emailAddresses.id,
      mailboxId: emailAddresses.mailboxId,
      address: emailAddresses.address,
      displayName: emailAddresses.displayName,
      isPrimary: emailAddresses.isPrimary,
    })
    .from(emailAddresses)
    .where(
      and(
        inArray(emailAddresses.mailboxId, ids),
        eq(emailAddresses.isActive, true),
        isNull(emailAddresses.deletedAt),
      ),
    );

  const unread = await db
    .select({ mailboxId: messages.mailboxId, total: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        inArray(messages.mailboxId, ids),
        eq(messages.isRead, false),
        eq(messages.isDeleted, false),
        eq(messages.isDraft, false),
      ),
    )
    .groupBy(messages.mailboxId);

  const unreadByMailbox = new Map(unread.map((row) => [row.mailboxId, Number(row.total)]));

  const perms = await db
    .select({
      memberId: mailboxPermissions.memberId,
      permission: mailboxPermissions.permission,
    })
    .from(mailboxPermissions)
    .where(
      inArray(
        mailboxPermissions.memberId,
        memberships.map((row) => row.memberId),
      ),
    );

  const permsByMember = new Map<string, MailboxPermission[]>();
  for (const row of perms) {
    const current = permsByMember.get(row.memberId) ?? [];
    current.push(row.permission);
    permsByMember.set(row.memberId, current);
  }

  return memberships.map((row) => {
    const role = row.ownerId === userId ? "owner" : row.role;
    const permissions = permissionsForRole(role);
    for (const permission of permsByMember.get(row.memberId) ?? []) {
      if (!permissions.includes(permission)) permissions.push(permission);
    }
    return {
      id: row.mailboxId,
      name: row.name,
      slug: row.slug,
      role,
      permissions,
      addresses: addresses
        .filter((address) => address.mailboxId === row.mailboxId)
        .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
        .map((address) => ({
          id: address.id,
          address: address.address,
          displayName: address.displayName,
          isPrimary: address.isPrimary,
        })),
      unreadCount: unreadByMailbox.get(row.mailboxId) ?? 0,
    } satisfies MailboxSummary;
  });
}

/** Creates the six system folders when they are missing. */
export async function ensureSystemFolders(db: Database, mailboxId: string): Promise<void> {
  const existing = await db
    .select({ kind: folders.kind })
    .from(folders)
    .where(and(eq(folders.mailboxId, mailboxId), isNull(folders.deletedAt)));
  const present = new Set(existing.map((row) => row.kind));

  const missing = SYSTEM_FOLDER_KINDS.filter((kind) => !present.has(kind)).map((kind) => ({
    id: newId(),
    mailboxId,
    name: FOLDER_KIND_LABELS[kind],
    kind,
    isSystem: true,
    sortOrder: SYSTEM_FOLDER_SORT_ORDER[kind],
  }));

  if (missing.length > 0) {
    await db.insert(folders).values(missing);
  }
}

export function addressBelongsToDomain(address: string): boolean {
  const env = serverEnv();
  const normalized = normalizeEmail(address);
  return normalized.endsWith(`@${env.mailDomain}`);
}

export async function countMailboxMessages(db: Database, mailboxId: string): Promise<number> {
  const rows = await db
    .select({ total: count() })
    .from(messages)
    .where(and(eq(messages.mailboxId, mailboxId), eq(messages.isDeleted, false)));
  return Number(rows[0]?.total ?? 0);
}

export interface CreateMailboxInput {
  name: string;
  slug: string;
  ownerId: string;
  primaryAddress?: string;
  displayName?: string | null;
}

export type CreateMailboxResult =
  | { ok: true; mailboxId: string }
  | { ok: false; response: Response };

/**
 * Provisions a mailbox: mailbox row, owner membership, primary address, six
 * system folders and a settings row. `db.batch` keeps the insert list together
 * (D1 batches are atomic in the Workers runtime; the HTTP shim documents its
 * limits separately).
 */
export async function createMailbox(
  db: Database,
  input: CreateMailboxInput,
): Promise<CreateMailboxResult> {
  const env = serverEnv();
  const slugTaken = await db
    .select({ id: mailboxes.id })
    .from(mailboxes)
    .where(eq(mailboxes.slug, input.slug))
    .limit(1);
  if (slugTaken.length > 0) {
    return {
      ok: false,
      response: apiError({ code: ERROR_CODES.conflict, message: "That mailbox slug is already in use." }),
    };
  }

  const address = normalizeEmail(input.primaryAddress ?? `${input.slug}@${env.mailDomain}`);
  if (!addressBelongsToDomain(address)) {
    return {
      ok: false,
      response: apiError({
        code: ERROR_CODES.unprocessable,
        message: `Addresses must be on @${env.mailDomain}.`,
      }),
    };
  }

  const addressTaken = await db
    .select({ id: emailAddresses.id })
    .from(emailAddresses)
    .where(eq(emailAddresses.address, address))
    .limit(1);
  if (addressTaken.length > 0) {
    return {
      ok: false,
      response: apiError({
        code: ERROR_CODES.conflict,
        message: "That address is already assigned to a mailbox.",
      }),
    };
  }

  const mailboxId = newId();
  const memberId = newId();
  const now = new Date();

  await db.batch([
    db.insert(mailboxes).values({
      id: mailboxId,
      name: input.name,
      slug: input.slug,
      ownerId: input.ownerId,
      quotaMessages: DEFAULT_MAILBOX_QUOTA_MESSAGES,
    }),
    db.insert(mailboxMembers).values({
      id: memberId,
      mailboxId,
      userId: input.ownerId,
      role: "owner",
    }),
    db.insert(emailAddresses).values({
      id: newId(),
      mailboxId,
      address,
      displayName: input.displayName ?? input.name,
      isPrimary: true,
      isActive: true,
    }),
    db.insert(mailboxSettings).values({
      id: newId(),
      mailboxId,
      defaultFolderKind: "inbox",
    }),
    db.insert(folders).values(
      SYSTEM_FOLDER_KINDS.map((kind) => ({
        id: newId(),
        mailboxId,
        name: FOLDER_KIND_LABELS[kind],
        kind,
        isSystem: true,
        sortOrder: SYSTEM_FOLDER_SORT_ORDER[kind],
        createdAt: now,
        updatedAt: now,
      })),
    ),
  ]);

  return { ok: true, mailboxId };
}
