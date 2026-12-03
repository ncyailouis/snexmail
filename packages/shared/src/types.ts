import type { MailboxPermission, MailboxRole, MessageFlag, SystemFolderKind } from "./constants";
import type { AuthResultValue } from "./auth-results";
import type { SpamStatus } from "./spam";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  role: "user" | "admin";
}

export interface MailboxSummary {
  id: string;
  name: string;
  slug: string;
  role: MailboxRole;
  permissions: MailboxPermission[];
  addresses: Array<{ id: string; address: string; displayName: string | null; isPrimary: boolean }>;
  unreadCount?: number;
}

export interface FolderSummary {
  id: string;
  name: string;
  kind: SystemFolderKind | "custom";
  isSystem: boolean;
  sortOrder: number;
  unreadCount?: number;
  totalCount?: number;
}

export interface MessageAddress {
  name: string | null;
  email: string;
}

export interface MessageSummary {
  id: string;
  mailboxId: string;
  folderId: string;
  folderKind: string;
  direction: "inbound" | "outbound";
  subject: string;
  from: MessageAddress;
  to: MessageAddress[];
  snippet: string;
  receivedAt: string;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  spamStatus: SpamStatus | string;
  labels: Array<{ id: string; name: string; color: string | null }>;
}

export interface AttachmentSummary {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  isInline: boolean;
  contentId: string | null;
}

export interface MessageDetail extends MessageSummary {
  bodyHtml: string | null;
  bodyText: string | null;
  cc: MessageAddress[];
  bcc: MessageAddress[];
  replyTo: MessageAddress | null;
  messageIdHeader: string | null;
  inReplyTo: string | null;
  referencesHeader: string | null;
  threadId: string | null;
  attachments: AttachmentSummary[];
  flags: MessageFlag[];
  authentication: {
    available: boolean;
    trusted: boolean;
    spf: AuthResultValue | "unavailable" | "unverified";
    dkim: AuthResultValue | "unavailable" | "unverified";
    dmarc: AuthResultValue | "unavailable" | "unverified";
  };
  spam: { score: number; status: SpamStatus | string };
  sizeBytes: number;
  createdAt: string;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface AuthContext {
  user: SessionUser;
  sessionId: string;
}

export interface MailboxAccess {
  mailbox: { id: string; name: string; slug: string; ownerId: string };
  role: MailboxRole;
  permissions: MailboxPermission[];
}
