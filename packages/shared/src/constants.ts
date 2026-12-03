/**
 * Shared constants for both the Next.js app and the Cloudflare Email Worker.
 * Keep this module free of Node.js and Cloudflare-specific APIs.
 */

export const SYSTEM_FOLDER_KINDS = [
  "inbox",
  "sent",
  "drafts",
  "spam",
  "archive",
  "trash",
] as const;

export type SystemFolderKind = (typeof SYSTEM_FOLDER_KINDS)[number];

export const FOLDER_KIND_LABELS: Record<SystemFolderKind, string> = {
  inbox: "Inbox",
  sent: "Sent",
  drafts: "Drafts",
  spam: "Spam",
  archive: "Archive",
  trash: "Trash",
};

/** Display order of the system folders, shared by folder creation in both runtimes. */
export const SYSTEM_FOLDER_SORT_ORDER: Record<SystemFolderKind, number> = {
  inbox: 0,
  sent: 1,
  drafts: 2,
  spam: 3,
  archive: 4,
  trash: 5,
};

export const MAILBOX_ROLES = ["owner", "admin", "member", "readonly"] as const;
export type MailboxRole = (typeof MAILBOX_ROLES)[number];

/** Granular permissions granted through `mailbox_permissions`. */
export const MAILBOX_PERMISSIONS = [
  "read",
  "send",
  "manage_mailbox",
  "manage_members",
] as const;
export type MailboxPermission = (typeof MAILBOX_PERMISSIONS)[number];

export const MESSAGE_FLAGS = ["answered", "forwarded", "pinned", "important"] as const;
export type MessageFlag = (typeof MESSAGE_FLAGS)[number];

/** Cloudflare Email Routing caps inbound messages at 25 MiB. */
export const MAX_RAW_MESSAGE_BYTES = 25 * 1024 * 1024;
/** Per-attachment limit enforced before storing to R2. */
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
/** Total attachment budget per message. */
export const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;
/** Body text we keep in D1 (R2 keeps the original MIME). */
export const MAX_STORED_BODY_BYTES = 512 * 1024;

export const SPAM_SPAM_THRESHOLD = 60;
export const SPAM_SUSPICIOUS_THRESHOLD = 25;

export const R2_BUCKET_NAME = "mail-storage";

/** Object key prefixes. Never build these from user-controlled filenames. */
export const R2_PREFIX = {
  raw: "raw",
  attachments: "attachments",
  inline: "inline",
  failed: "failed",
  exports: "exports",
} as const;

export const PAGE_SIZE_DEFAULT = 25;
export const PAGE_SIZE_MAX = 100;

/** Maileroo accepts a 24 character hexadecimal reference id. */
export const MAILEROO_REFERENCE_ID_LENGTH = 24;

export const TRUSTED_AUTHSERV_ID = "mx.cloudflare.net";

export const DEFAULT_MAILBOX_QUOTA_MESSAGES = 50_000;
