import { z } from "zod";
import {
  MAILBOX_PERMISSIONS,
  MAILBOX_ROLES,
  MESSAGE_FLAGS,
  PAGE_SIZE_MAX,
  SYSTEM_FOLDER_KINDS,
} from "./constants";

export const emailSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .toLowerCase()
  .regex(
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    "Enter a valid email address",
  );

export const uuidSchema = z.uuid();

export const displayNameSchema = z.string().trim().max(200).optional();

export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(200, "Password is too long")
  .regex(/[a-z]/, "Include a lowercase letter")
  .regex(/[A-Z]/, "Include an uppercase letter")
  .regex(/[0-9]/, "Include a number");

export const paginationSchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(25),
});

/**
 * Query strings only ever carry text, so `z.coerce.boolean()` would turn the
 * literal "false" into `true`. Accept the common encodings explicitly.
 */
const booleanQuerySchema = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((value) => value === true || value === "true" || value === "1")
  .optional();

export const mailboxCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/, "Use lowercase letters, numbers and dashes"),
});

export const mailboxUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
});

export const addressCreateSchema = z.object({
  address: emailSchema,
  displayName: displayNameSchema,
  isPrimary: z.boolean().optional(),
});

export const addressUpdateSchema = z.object({
  displayName: displayNameSchema.nullable(),
  isPrimary: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const memberInviteSchema = z.object({
  email: emailSchema,
  role: z.enum(MAILBOX_ROLES),
  permissions: z.array(z.enum(MAILBOX_PERMISSIONS)).max(8).optional(),
});

export const memberUpdateSchema = z.object({
  role: z.enum(MAILBOX_ROLES).optional(),
  permissions: z.array(z.enum(MAILBOX_PERMISSIONS)).max(8).optional(),
});

export const settingsUpdateSchema = z.object({
  signatureHtml: z.string().max(20_000).nullable().optional(),
  autoReplyEnabled: z.boolean().optional(),
  autoReplySubject: z.string().trim().max(200).nullable().optional(),
  autoReplyBody: z.string().max(20_000).nullable().optional(),
  retentionDays: z.number().int().min(0).max(3650).optional(),
  defaultFolderKind: z.enum(SYSTEM_FOLDER_KINDS).optional(),
});

export const folderCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});

export const folderUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});

export const messageListSchema = z.object({
  mailboxId: uuidSchema,
  folderId: uuidSchema.optional(),
  folderKind: z.enum(SYSTEM_FOLDER_KINDS).optional(),
  labelId: uuidSchema.optional(),
  unreadOnly: booleanQuerySchema,
  starredOnly: booleanQuerySchema,
  hasAttachments: booleanQuerySchema,
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(25),
});

export const messagePatchSchema = z
  .object({
    isRead: z.boolean().optional(),
    isStarred: z.boolean().optional(),
    folderId: uuidSchema.optional(),
    addFlags: z.array(z.enum(MESSAGE_FLAGS)).max(8).optional(),
    removeFlags: z.array(z.enum(MESSAGE_FLAGS)).max(8).optional(),
    addLabelIds: z.array(uuidSchema).max(50).optional(),
    removeLabelIds: z.array(uuidSchema).max(50).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes supplied" });

export const messageMoveSchema = z.object({
  folderId: uuidSchema,
});

export const bulkActionSchema = z.object({
  messageIds: z.array(uuidSchema).min(1).max(200),
  action: z.enum(["read", "unread", "star", "unstar", "archive", "trash", "spam", "restore", "delete"]),
});

export const recipientSchema = z.object({
  // `null` is what the composer and parsed drafts produce for a bare address.
  name: z.string().trim().max(200).nullable().optional(),
  email: emailSchema,
});

export const sendMessageSchema = z.object({
  mailboxId: uuidSchema,
  fromAddressId: uuidSchema.optional(),
  to: z.array(recipientSchema).min(1).max(100),
  cc: z.array(recipientSchema).max(100).optional(),
  bcc: z.array(recipientSchema).max(100).optional(),
  subject: z.string().max(500).default(""),
  text: z.string().max(500_000).optional(),
  html: z.string().max(1_000_000).optional(),
  inReplyTo: z.string().max(998).optional(),
  references: z.array(z.string().max(998)).max(50).optional(),
  draftId: uuidSchema.optional(),
});

export const draftCreateSchema = z.object({
  mailboxId: uuidSchema,
  to: z.array(recipientSchema).max(100).optional(),
  cc: z.array(recipientSchema).max(100).optional(),
  bcc: z.array(recipientSchema).max(100).optional(),
  subject: z.string().max(500).optional(),
  text: z.string().max(500_000).optional(),
  html: z.string().max(1_000_000).optional(),
  inReplyTo: z.string().max(998).optional(),
  fromAddressId: uuidSchema.optional(),
});

export const draftUpdateSchema = draftCreateSchema.partial().omit({ mailboxId: true });

export const labelCreateSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Use a hex colour such as #2563eb")
    .optional(),
});

export const labelUpdateSchema = labelCreateSchema.partial();

export const contactCreateSchema = z.object({
  name: z.string().trim().max(200).optional(),
  email: emailSchema,
  notes: z.string().max(2000).optional(),
});

export const contactUpdateSchema = contactCreateSchema.partial();

export const senderRuleSchema = z.object({
  /** A full address ("a@b.example") or a domain ("b.example"). */
  pattern: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(254)
    .regex(/^(@?[a-z0-9.-]+\.[a-z]{2,63}|[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,63})$/),
  reason: z.string().trim().max(500).optional(),
});

export const spamReportSchema = z.object({
  messageId: uuidSchema,
  reason: z.enum(["spam", "phishing", "malware", "harassment", "other"]).default("spam"),
  detail: z.string().max(2000).optional(),
});

export const searchSchema = z.object({
  mailboxId: uuidSchema,
  q: z.string().trim().min(1).max(200),
  folderKind: z.enum(SYSTEM_FOLDER_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type DraftCreateInput = z.infer<typeof draftCreateSchema>;
export type MessageListInput = z.infer<typeof messageListSchema>;
