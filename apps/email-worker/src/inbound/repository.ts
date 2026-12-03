import { and, eq, isNull, sql } from "drizzle-orm";
import { type BatchItem } from "drizzle-orm/batch";
import {
  allowedSenders,
  attachments as attachmentsTable,
  auditLogs,
  blockedSenders,
  emailAddresses,
  folders,
  mailboxes,
  messageRecipients,
  messages,
  type Database,
} from "@mail/database";
import {
  findMatchingSenderPattern,
  normalizeEmail,
} from "@mail/shared";
import { recipientCandidates } from "./recipients";

/**
 * The inbound pipeline's data access boundary.
 *
 * Splitting the interface from the SQL lets the pipeline be exercised in unit
 * tests with an in-memory repository while the production implementation keeps
 * every query in one file, easy to review against the schema indexes.
 */

export interface ResolvedMailbox {
  mailboxId: string;
  mailboxName: string;
  addressId: string;
  address: string;
  isPrimary: boolean;
}

export type DeliveryFolderKind = "inbox" | "spam";

export interface SenderPolicy {
  blockedBy: string | null;
  allowedBy: string | null;
}

export type MessageInsert = typeof messages.$inferInsert;
export type RecipientInsert = typeof messageRecipients.$inferInsert;
export type AttachmentInsert = typeof attachmentsTable.$inferInsert;
export type AuditInsert = typeof auditLogs.$inferInsert;

export interface InboundWrite {
  message: MessageInsert;
  recipients: RecipientInsert[];
  attachments: AttachmentInsert[];
  audit: AuditInsert;
}

export interface InboundRepository {
  resolveMailbox(recipient: string): Promise<ResolvedMailbox | null>;
  resolveDeliveryFolder(mailboxId: string, kind: DeliveryFolderKind): Promise<string>;
  loadSenderPolicy(mailboxId: string, senderEmail: string): Promise<SenderPolicy>;
  countPriorMessages(mailboxId: string, senderEmail: string): Promise<number>;
  findExistingMessage(mailboxId: string, messageIdHeader: string): Promise<string | null>;
  /** Atomic write of the message and its dependants. */
  createMessage(write: InboundWrite): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* D1 implementation                                                          */
/* -------------------------------------------------------------------------- */

export function createInboundRepository(db: Database): InboundRepository {
  return {
    async resolveMailbox(recipient) {
      for (const candidate of recipientCandidates(recipient)) {
        const rows = await db
          .select({
            mailboxId: mailboxes.id,
            mailboxName: mailboxes.name,
            addressId: emailAddresses.id,
            address: emailAddresses.address,
            isPrimary: emailAddresses.isPrimary,
          })
          .from(emailAddresses)
          .innerJoin(mailboxes, eq(emailAddresses.mailboxId, mailboxes.id))
          .where(
            and(
              eq(emailAddresses.address, candidate),
              eq(emailAddresses.isActive, true),
              isNull(emailAddresses.deletedAt),
              isNull(mailboxes.deletedAt),
            ),
          )
          .limit(1);

        const row = rows[0];
        if (row) return row;
      }
      return null;
    },

    async resolveDeliveryFolder(mailboxId, kind) {
      const rows = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.mailboxId, mailboxId),
            eq(folders.kind, kind),
            isNull(folders.deletedAt),
          ),
        )
        .orderBy(folders.sortOrder)
        .limit(1);

      const folder = rows[0];
      if (!folder) throw new Error(`mailbox ${mailboxId} has no ${kind} folder`);
      return folder.id;
    },

    async loadSenderPolicy(mailboxId, senderEmail) {
      const blocked = await db
        .select({ pattern: blockedSenders.pattern })
        .from(blockedSenders)
        .where(eq(blockedSenders.mailboxId, mailboxId));

      const blockedBy = findMatchingSenderPattern(
        blocked.map((row) => row.pattern),
        senderEmail,
      );
      if (blockedBy) return { blockedBy, allowedBy: null };

      const allowed = await db
        .select({ pattern: allowedSenders.pattern })
        .from(allowedSenders)
        .where(eq(allowedSenders.mailboxId, mailboxId));

      return {
        blockedBy: null,
        allowedBy: findMatchingSenderPattern(
          allowed.map((row) => row.pattern),
          senderEmail,
        ),
      };
    },

    async countPriorMessages(mailboxId, senderEmail) {
      const rows = await db
        .select({ total: sql<number>`count(*)` })
        .from(messages)
        .where(
          and(
            eq(messages.mailboxId, mailboxId),
            eq(messages.fromEmail, normalizeEmail(senderEmail)),
            eq(messages.direction, "inbound"),
          ),
        );
      return Number(rows[0]?.total ?? 0);
    },

    async findExistingMessage(mailboxId, messageIdHeader) {
      const rows = await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(eq(messages.mailboxId, mailboxId), eq(messages.messageIdHeader, messageIdHeader)),
        )
        .limit(1);
      return rows[0]?.id ?? null;
    },

    async createMessage(write) {
      const statements: BatchItem<"sqlite">[] = [db.insert(messages).values(write.message)];

      if (write.recipients.length > 0) {
        statements.push(db.insert(messageRecipients).values(write.recipients));
      }
      if (write.attachments.length > 0) {
        statements.push(db.insert(attachmentsTable).values(write.attachments));
      }
      statements.push(db.insert(auditLogs).values(write.audit));

      const [first, ...rest] = statements;
      if (!first) throw new Error("inbound write produced no statements");
      // D1's Workers `batch()` runs the statement list as one transaction.
      await db.batch([first, ...rest]);
    },
  };
}
