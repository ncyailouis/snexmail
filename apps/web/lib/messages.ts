import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  attachments,
  folders,
  labels,
  messageFlags,
  messageLabels,
  messageRecipients,
  messages,
  type Database,
} from "@mail/database";
import {
  EMPTY_AUTH_RESULTS,
  FOLDER_KIND_LABELS,
  describeAuthentication,
  newId,
  type AuthResultValue,
  type MessageDetail,
  type MessageSummary,
  type Paginated,
  type SystemFolderKind,
} from "@mail/shared";

/**
 * Message queries and mutations.
 *
 * List queries always scope by mailbox first, then by folder/flags. Cursors are
 * `(receivedAt, id)` pairs so paging is stable even when several messages share
 * a timestamp.
 */

export interface MessageListFilters {
  folderId?: string;
  folderKind?: SystemFolderKind;
  labelId?: string;
  unreadOnly?: boolean;
  starredOnly?: boolean;
  hasAttachments?: boolean;
  cursor?: string;
  limit: number;
}

interface Cursor {
  receivedAt: number;
  id: string;
}

function encodeCursor(cursor: Cursor): string {
  return btoa(JSON.stringify(cursor)).replace(/=+$/, "");
}

function decodeCursor(value: string | undefined): Cursor | null {
  if (!value) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(atob(normalized)) as Partial<Cursor>;
    if (typeof parsed.receivedAt !== "number" || typeof parsed.id !== "string") return null;
    return { receivedAt: parsed.receivedAt, id: parsed.id };
  } catch {
    return null;
  }
}

export async function findFolderByKind(
  db: Database,
  mailboxId: string,
  kind: SystemFolderKind,
): Promise<string | null> {
  const rows = await db
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.mailboxId, mailboxId), eq(folders.kind, kind), isNull(folders.deletedAt)))
    .orderBy(folders.sortOrder)
    .limit(1);
  return rows[0]?.id ?? null;
}

export async function folderBelongsToMailbox(
  db: Database,
  mailboxId: string,
  folderId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.id, folderId), eq(folders.mailboxId, mailboxId), isNull(folders.deletedAt)))
    .limit(1);
  return rows.length > 0;
}

interface SummaryRow {
  id: string;
  mailboxId: string;
  folderId: string;
  folderKind: string;
  direction: "inbound" | "outbound";
  subject: string;
  fromName: string | null;
  fromEmail: string;
  snippet: string;
  receivedAt: Date;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  spamStatus: string;
}

async function decorateSummaries(
  db: Database,
  rows: SummaryRow[],
): Promise<MessageSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const recipients = await db
    .select({
      messageId: messageRecipients.messageId,
      name: messageRecipients.name,
      email: messageRecipients.email,
    })
    .from(messageRecipients)
    .where(and(inArray(messageRecipients.messageId, ids), eq(messageRecipients.kind, "to")))
    .orderBy(asc(messageRecipients.createdAt));

  const labelRows = await db
    .select({
      messageId: messageLabels.messageId,
      id: labels.id,
      name: labels.name,
      color: labels.color,
    })
    .from(messageLabels)
    .innerJoin(labels, eq(messageLabels.labelId, labels.id))
    .where(inArray(messageLabels.messageId, ids));

  const recipientsByMessage = new Map<string, Array<{ name: string | null; email: string }>>();
  for (const row of recipients) {
    const list = recipientsByMessage.get(row.messageId) ?? [];
    list.push({ name: row.name, email: row.email });
    recipientsByMessage.set(row.messageId, list);
  }

  const labelsByMessage = new Map<string, Array<{ id: string; name: string; color: string | null }>>();
  for (const row of labelRows) {
    const list = labelsByMessage.get(row.messageId) ?? [];
    list.push({ id: row.id, name: row.name, color: row.color });
    labelsByMessage.set(row.messageId, list);
  }

  return rows.map((row) => ({
    id: row.id,
    mailboxId: row.mailboxId,
    folderId: row.folderId,
    folderKind: row.folderKind,
    direction: row.direction,
    subject: row.subject,
    from: { name: row.fromName, email: row.fromEmail },
    to: recipientsByMessage.get(row.id) ?? [],
    snippet: row.snippet,
    receivedAt: row.receivedAt.toISOString(),
    isRead: row.isRead,
    isStarred: row.isStarred,
    hasAttachments: row.hasAttachments,
    spamStatus: row.spamStatus,
    labels: labelsByMessage.get(row.id) ?? [],
  }));
}

const SUMMARY_SELECT = {
  id: messages.id,
  mailboxId: messages.mailboxId,
  folderId: messages.folderId,
  folderKind: folders.kind,
  direction: messages.direction,
  subject: messages.subject,
  fromName: messages.fromName,
  fromEmail: messages.fromEmail,
  snippet: messages.snippet,
  receivedAt: messages.receivedAt,
  isRead: messages.isRead,
  isStarred: messages.isStarred,
  hasAttachments: messages.hasAttachments,
  spamStatus: messages.spamStatus,
} as const;

export async function listMessages(
  db: Database,
  mailboxId: string,
  filters: MessageListFilters,
): Promise<Paginated<MessageSummary>> {
  let folderId = filters.folderId;
  if (!folderId && filters.folderKind) {
    folderId = (await findFolderByKind(db, mailboxId, filters.folderKind)) ?? undefined;
  }

  const conditions: SQL[] = [
    eq(messages.mailboxId, mailboxId),
    eq(messages.isDeleted, false),
  ];
  if (folderId) conditions.push(eq(messages.folderId, folderId));
  if (filters.unreadOnly) conditions.push(eq(messages.isRead, false));
  if (filters.starredOnly) conditions.push(eq(messages.isStarred, true));
  if (filters.hasAttachments) conditions.push(eq(messages.hasAttachments, true));
  if (filters.labelId) {
    conditions.push(
      inArray(
        messages.id,
        db
          .select({ id: messageLabels.messageId })
          .from(messageLabels)
          .where(eq(messageLabels.labelId, filters.labelId)),
      ),
    );
  }

  const cursor = decodeCursor(filters.cursor);
  if (cursor) {
    const receivedAt = new Date(cursor.receivedAt);
    conditions.push(
      or(
        lt(messages.receivedAt, receivedAt),
        and(eq(messages.receivedAt, receivedAt), lt(messages.id, cursor.id)),
      ) as SQL,
    );
  }

  const rows = await db
    .select(SUMMARY_SELECT)
    .from(messages)
    .innerJoin(folders, eq(messages.folderId, folders.id))
    .where(and(...conditions))
    .orderBy(desc(messages.receivedAt), desc(messages.id))
    .limit(filters.limit + 1);

  const page = rows.slice(0, filters.limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > filters.limit && last
      ? encodeCursor({ receivedAt: last.receivedAt.getTime(), id: last.id })
      : null;

  return { items: await decorateSummaries(db, page as SummaryRow[]), nextCursor };
}

export async function countMessages(
  db: Database,
  mailboxId: string,
  filters: Omit<MessageListFilters, "cursor" | "limit">,
): Promise<number> {
  const conditions: SQL[] = [eq(messages.mailboxId, mailboxId), eq(messages.isDeleted, false)];
  if (filters.folderId) conditions.push(eq(messages.folderId, filters.folderId));
  if (filters.folderKind) {
    const folderId = await findFolderByKind(db, mailboxId, filters.folderKind);
    if (folderId) conditions.push(eq(messages.folderId, folderId));
  }
  if (filters.unreadOnly) conditions.push(eq(messages.isRead, false));
  if (filters.starredOnly) conditions.push(eq(messages.isStarred, true));

  const rows = await db
    .select({ total: count() })
    .from(messages)
    .where(and(...conditions));
  return Number(rows[0]?.total ?? 0);
}

export type MessageLookup = { ok: true; detail: MessageDetail } | { ok: false };

export async function getMessageDetail(
  db: Database,
  mailboxId: string,
  messageId: string,
): Promise<MessageLookup> {
  const rows = await db
    .select({
      ...SUMMARY_SELECT,
      bodyText: messages.bodyText,
      bodyHtml: messages.bodyHtml,
      replyToEmail: messages.replyToEmail,
      messageIdHeader: messages.messageIdHeader,
      inReplyTo: messages.inReplyTo,
      referencesHeader: messages.referencesHeader,
      threadId: messages.threadId,
      sizeBytes: messages.sizeBytes,
      createdAt: messages.createdAt,
      spamScore: messages.spamScore,
      authSpf: messages.authSpf,
      authDkim: messages.authDkim,
      authDmarc: messages.authDmarc,
      authTrusted: messages.authTrusted,
    })
    .from(messages)
    .innerJoin(folders, eq(messages.folderId, folders.id))
    .where(and(eq(messages.id, messageId), eq(messages.mailboxId, mailboxId)))
    .limit(1);

  const row = rows[0];
  if (!row) return { ok: false };

  const [recipientRows, attachmentRows, flagRows] = await Promise.all([
    db
      .select({
        kind: messageRecipients.kind,
        name: messageRecipients.name,
        email: messageRecipients.email,
      })
      .from(messageRecipients)
      .where(eq(messageRecipients.messageId, messageId))
      .orderBy(asc(messageRecipients.createdAt)),
    db
      .select({
        id: attachments.id,
        filename: attachments.filename,
        contentType: attachments.contentType,
        sizeBytes: attachments.sizeBytes,
        isInline: attachments.isInline,
        contentId: attachments.contentId,
      })
      .from(attachments)
      .where(eq(attachments.messageId, messageId))
      .orderBy(asc(attachments.createdAt)),
    db
      .select({ flag: messageFlags.flag })
      .from(messageFlags)
      .where(eq(messageFlags.messageId, messageId)),
  ]);

  const summary = (await decorateSummaries(db, [row as SummaryRow]))[0];
  if (!summary) return { ok: false };

  const authentication: MessageDetail["authentication"] = describeAuthentication({
    ...EMPTY_AUTH_RESULTS,
    present: row.authSpf !== null || row.authDkim !== null || row.authDmarc !== null,
    trusted: row.authTrusted,
    spf: (row.authSpf ?? "unknown") as AuthResultValue,
    dkim: (row.authDkim ?? "unknown") as AuthResultValue,
    dmarc: (row.authDmarc ?? "unknown") as AuthResultValue,
  }) as MessageDetail["authentication"];

  return {
    ok: true,
    detail: {
      ...summary,
      bodyText: row.bodyText,
      bodyHtml: row.bodyHtml,
      to: recipientRows.filter((entry) => entry.kind === "to").map(({ name, email }) => ({ name, email })),
      cc: recipientRows.filter((entry) => entry.kind === "cc").map(({ name, email }) => ({ name, email })),
      bcc: recipientRows.filter((entry) => entry.kind === "bcc").map(({ name, email }) => ({ name, email })),
      replyTo: row.replyToEmail ? { name: null, email: row.replyToEmail } : null,
      messageIdHeader: row.messageIdHeader,
      inReplyTo: row.inReplyTo,
      referencesHeader: row.referencesHeader,
      threadId: row.threadId,
      attachments: attachmentRows,
      flags: flagRows.map((entry) => entry.flag),
      authentication,
      spam: { score: row.spamScore, status: row.spamStatus },
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt.toISOString(),
    },
  };
}

export interface MessagePatch {
  isRead?: boolean;
  isStarred?: boolean;
  folderId?: string;
  addFlags?: Array<"answered" | "forwarded" | "pinned" | "important">;
  removeFlags?: Array<"answered" | "forwarded" | "pinned" | "important">;
  addLabelIds?: string[];
  removeLabelIds?: string[];
}

export async function patchMessage(
  db: Database,
  mailboxId: string,
  messageId: string,
  patch: MessagePatch,
): Promise<boolean> {
  const exists = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.mailboxId, mailboxId)))
    .limit(1);
  if (exists.length === 0) return false;

  if (patch.folderId && !(await folderBelongsToMailbox(db, mailboxId, patch.folderId))) {
    return false;
  }

  const updates: Partial<typeof messages.$inferInsert> = { updatedAt: new Date() };
  if (patch.isRead !== undefined) updates.isRead = patch.isRead;
  if (patch.isStarred !== undefined) updates.isStarred = patch.isStarred;
  if (patch.folderId !== undefined) updates.folderId = patch.folderId;

  if (Object.keys(updates).length > 1) {
    await db.update(messages).set(updates).where(eq(messages.id, messageId));
  }

  if (patch.addFlags?.length) {
    await db
      .insert(messageFlags)
      .values(patch.addFlags.map((flag) => ({ id: newId(), messageId, flag })))
      .onConflictDoNothing();
  }
  if (patch.removeFlags?.length) {
    await db
      .delete(messageFlags)
      .where(and(eq(messageFlags.messageId, messageId), inArray(messageFlags.flag, patch.removeFlags)));
  }
  if (patch.addLabelIds?.length) {
    // Only labels owned by this mailbox may be attached; otherwise a guessed
    // label id from another mailbox would leak its name through the join.
    const owned = await db
      .select({ id: labels.id })
      .from(labels)
      .where(
        and(
          eq(labels.mailboxId, mailboxId),
          inArray(labels.id, patch.addLabelIds),
          isNull(labels.deletedAt),
        ),
      );
    if (owned.length > 0) {
      await db
        .insert(messageLabels)
        .values(owned.map((label) => ({ messageId, labelId: label.id })))
        .onConflictDoNothing();
    }
  }
  if (patch.removeLabelIds?.length) {
    await db
      .delete(messageLabels)
      .where(
        and(eq(messageLabels.messageId, messageId), inArray(messageLabels.labelId, patch.removeLabelIds)),
      );
  }

  return true;
}

export type BulkAction =
  | "read"
  | "unread"
  | "star"
  | "unstar"
  | "archive"
  | "trash"
  | "spam"
  | "restore"
  | "delete";

export async function applyBulkAction(
  db: Database,
  mailboxId: string,
  messageIds: string[],
  action: BulkAction,
): Promise<number> {
  if (messageIds.length === 0) return 0;

  const scope = and(eq(messages.mailboxId, mailboxId), inArray(messages.id, messageIds));

  if (action === "read" || action === "unread") {
    await db
      .update(messages)
      .set({ isRead: action === "read", updatedAt: new Date() })
      .where(scope);
    return messageIds.length;
  }
  if (action === "star" || action === "unstar") {
    await db
      .update(messages)
      .set({ isStarred: action === "star", updatedAt: new Date() })
      .where(scope);
    return messageIds.length;
  }

  if (action === "delete") {
    await db
      .update(messages)
      .set({ isDeleted: true, deletedAt: new Date(), updatedAt: new Date() })
      .where(scope);
    return messageIds.length;
  }

  const kind: SystemFolderKind =
    action === "archive"
      ? "archive"
      : action === "trash"
        ? "trash"
        : action === "spam"
          ? "spam"
          : "inbox";

  const folderId = await findFolderByKind(db, mailboxId, kind);
  if (!folderId) return 0;

  await db
    .update(messages)
    .set({ folderId, updatedAt: new Date() })
    .where(scope);
  return messageIds.length;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export async function searchMessages(
  db: Database,
  mailboxId: string,
  query: string,
  filters: { folderKind?: SystemFolderKind; limit: number },
): Promise<MessageSummary[]> {
  const pattern = `%${escapeLike(query.trim().toLowerCase())}%`;
  const conditions: SQL[] = [
    eq(messages.mailboxId, mailboxId),
    eq(messages.isDeleted, false),
    sql`(lower(${messages.subject}) LIKE ${pattern} ESCAPE '\\' OR lower(coalesce(${messages.bodyText}, '')) LIKE ${pattern} ESCAPE '\\' OR lower(${messages.fromEmail}) LIKE ${pattern} ESCAPE '\\' OR lower(${messages.snippet}) LIKE ${pattern} ESCAPE '\\')`,
  ];

  if (filters.folderKind) {
    const folderId = await findFolderByKind(db, mailboxId, filters.folderKind);
    if (folderId) conditions.push(eq(messages.folderId, folderId));
  }

  const rows = await db
    .select(SUMMARY_SELECT)
    .from(messages)
    .innerJoin(folders, eq(messages.folderId, folders.id))
    .where(and(...conditions))
    .orderBy(desc(messages.receivedAt))
    .limit(filters.limit);

  return decorateSummaries(db, rows as SummaryRow[]);
}

/** Labels for the sidebar, with per-label message counts. */
export async function listLabels(
  db: Database,
  mailboxId: string,
): Promise<Array<{ id: string; name: string; color: string | null; count: number }>> {
  const rows = await db
    .select({
      id: labels.id,
      name: labels.name,
      color: labels.color,
      total: sql<number>`count(${messageLabels.messageId})`,
    })
    .from(labels)
    .leftJoin(messageLabels, eq(messageLabels.labelId, labels.id))
    .where(and(eq(labels.mailboxId, mailboxId), isNull(labels.deletedAt)))
    .groupBy(labels.id)
    .orderBy(asc(labels.name));

  return rows.map((row) => ({ id: row.id, name: row.name, color: row.color, count: Number(row.total) }));
}

export async function listFolders(
  db: Database,
  mailboxId: string,
): Promise<
  Array<{
    id: string;
    name: string;
    kind: string;
    isSystem: boolean;
    sortOrder: number;
    total: number;
    unread: number;
  }>
> {
  const rows = await db
    .select({
      id: folders.id,
      name: folders.name,
      kind: folders.kind,
      isSystem: folders.isSystem,
      sortOrder: folders.sortOrder,
      total: sql<number>`count(${messages.id})`,
      unread: sql<number>`coalesce(sum(case when ${messages.isRead} = 0 then 1 else 0 end), 0)`,
    })
    .from(folders)
    .leftJoin(
      messages,
      and(
        eq(messages.folderId, folders.id),
        eq(messages.isDeleted, false),
        eq(messages.isDraft, false),
      ),
    )
    .where(and(eq(folders.mailboxId, mailboxId), isNull(folders.deletedAt)))
    .groupBy(folders.id)
    .orderBy(asc(folders.sortOrder), asc(folders.name));

  return rows.map((row) => ({
    id: row.id,
    name: row.name || FOLDER_KIND_LABELS[row.kind as SystemFolderKind] || row.name,
    kind: row.kind,
    isSystem: row.isSystem,
    sortOrder: row.sortOrder,
    total: Number(row.total),
    unread: Number(row.unread),
  }));
}
