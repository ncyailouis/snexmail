import { auditLogs, type Database } from "@mail/database";
import { newId } from "@mail/shared";

/**
 * Audit trail writer.
 *
 * Metadata must never include message bodies, credentials or tokens. Callers
 * pass small, deliberate objects; the JSON is bounded so a single row cannot
 * exceed D1's comfortable row size.
 */

const MAX_METADATA_BYTES = 4_000;

export interface AuditInput {
  mailboxId: string | null;
  actorId: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
  ip?: string | null;
  userAgent?: string | null;
}

export async function recordAudit(db: Database, input: AuditInput): Promise<void> {
  let metadata: string | null = null;
  if (input.metadata) {
    const json = JSON.stringify(input.metadata);
    metadata = json.length <= MAX_METADATA_BYTES ? json : `${json.slice(0, MAX_METADATA_BYTES - 1)}…`;
  }

  await db.insert(auditLogs).values({
    id: newId(),
    mailboxId: input.mailboxId,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    metadata,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });
}
