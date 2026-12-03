import { and, asc, inArray, isNull, sql } from "drizzle-orm";
import { emailAddresses, mailboxMembers, mailboxes } from "@mail/database";
import { jsonOk } from "@mail/shared";
import { isResponse, requirePlatformAdmin, withApi } from "@/lib/api";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export const GET = withApi(async () => {
  const admin = await requirePlatformAdmin();
  if (isResponse(admin)) return admin;

  const db = getDb();
  const rows = await db
    .select({
      id: mailboxes.id,
      name: mailboxes.name,
      slug: mailboxes.slug,
      ownerId: mailboxes.ownerId,
      createdAt: mailboxes.createdAt,
    })
    .from(mailboxes)
    .where(isNull(mailboxes.deletedAt))
    .orderBy(asc(mailboxes.createdAt));

  if (rows.length === 0) return jsonOk({ mailboxes: [] });

  const ids = rows.map((row) => row.id);
  const addresses = await db
    .select({
      mailboxId: emailAddresses.mailboxId,
      address: emailAddresses.address,
      isPrimary: emailAddresses.isPrimary,
      isActive: emailAddresses.isActive,
    })
    .from(emailAddresses)
    .where(and(inArray(emailAddresses.mailboxId, ids), isNull(emailAddresses.deletedAt)));

  const members = await db
    .select({ mailboxId: mailboxMembers.mailboxId, total: sql<number>`count(*)` })
    .from(mailboxMembers)
    .where(and(inArray(mailboxMembers.mailboxId, ids), isNull(mailboxMembers.deletedAt)))
    .groupBy(mailboxMembers.mailboxId);

  return jsonOk({
    mailboxes: rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      addresses: addresses
        .filter((address) => address.mailboxId === row.id && address.isActive)
        .map((address) => address.address),
      memberCount: Number(members.find((member) => member.mailboxId === row.id)?.total ?? 0),
    })),
  });
});
