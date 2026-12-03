import { bytesToHex, timingSafeEqual } from "@mail/shared";
import { serverEnv } from "./env";

/**
 * Maileroo transactional email.
 *
 * Docs: https://maileroo.com/docs/api-reference/emails/send-email
 *
 *  - POST https://smtp.maileroo.com/api/v2/emails
 *  - `Authorization: Bearer <API key>`
 *  - payload addresses use `{ address, display_name }`
 *  - success response: `{ success: true, message, data: { reference_id } }`
 */

const ENDPOINT = "https://smtp.maileroo.com/api/v2/emails";
const REQUEST_TIMEOUT_MS = 20_000;
const REFERENCE_ID_RE = /^[0-9a-f]{24}$/i;

export interface MailerooAddress {
  email: string;
  name?: string | null;
}

export interface MailerooAttachment {
  filename: string;
  contentType: string;
  /** Base64-encoded file content. */
  contentBase64: string;
  inline?: boolean;
}

export interface MailerooMessage {
  from: MailerooAddress;
  to: MailerooAddress[];
  cc?: MailerooAddress[];
  bcc?: MailerooAddress[];
  replyTo?: MailerooAddress;
  subject: string;
  text?: string;
  html?: string;
  attachments?: MailerooAttachment[];
  /** Optional sender-supplied headers; values must be scalar. */
  headers?: Record<string, string>;
  /** 24-character hex id used to correlate webhook events. */
  referenceId?: string;
  tracking?: boolean;
}

export interface MailerooSuccess {
  referenceId: string;
  httpStatus: number;
  raw: unknown;
}

export class MailerooError extends Error {
  readonly httpStatus: number | null;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | null;
  readonly apiMessage: string | null;

  constructor(
    message: string,
    options: {
      httpStatus?: number | null;
      retryable?: boolean;
      retryAfterSeconds?: number | null;
      apiMessage?: string | null;
    } = {},
  ) {
    super(message);
    this.name = "MailerooError";
    this.httpStatus = options.httpStatus ?? null;
    this.retryable = options.retryable ?? false;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
    this.apiMessage = options.apiMessage ?? null;
  }
}

function toApiAddress(address: MailerooAddress): { address: string; display_name?: string } {
  const trimmed = address.name?.trim();
  return trimmed ? { address: address.email, display_name: trimmed } : { address: address.email };
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return null;
}

/** Generates a 24-character hex reference id (Maileroo's required format). */
export function newReferenceId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes.buffer);
}

export function isReferenceId(value: string): boolean {
  return REFERENCE_ID_RE.test(value);
}

export async function sendMailerooEmail(message: MailerooMessage): Promise<MailerooSuccess> {
  const env = serverEnv();

  if (!message.subject.trim()) {
    throw new MailerooError("Subject is required.", { retryable: false });
  }
  if (message.subject.length > 255) {
    throw new MailerooError("Subject exceeds Maileroo's 255 character limit.", { retryable: false });
  }
  if (!message.html && !message.text) {
    throw new MailerooError("Either an HTML or a text body is required.", { retryable: false });
  }

  const referenceId = message.referenceId ?? newReferenceId();
  const payload: Record<string, unknown> = {
    from: toApiAddress(message.from),
    to: message.to.map(toApiAddress),
    subject: message.subject,
    reference_id: referenceId,
  };
  if (message.cc?.length) payload.cc = message.cc.map(toApiAddress);
  if (message.bcc?.length) payload.bcc = message.bcc.map(toApiAddress);
  if (message.replyTo) payload.reply_to = toApiAddress(message.replyTo);
  if (message.html !== undefined) payload.html = message.html;
  if (message.text !== undefined) payload.plain = message.text;
  if (message.tracking !== undefined) payload.tracking = message.tracking;
  if (message.headers && Object.keys(message.headers).length > 0) {
    payload.headers = message.headers;
  }
  if (message.attachments?.length) {
    payload.attachments = message.attachments.map((attachment) => ({
      file_name: attachment.filename,
      content_type: attachment.contentType,
      content: attachment.contentBase64,
      inline: attachment.inline === true,
    }));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        // Maileroo sending keys are presented in X-API-Key. The API also
        // documents bearer auth, but its 401 response explicitly asks for this
        // header, and using it avoids ambiguity when a key is domain-scoped.
        "x-api-key": env.maileroo.apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    throw new MailerooError("Maileroo request failed before a response was received.", {
      retryable: true,
      apiMessage: error instanceof Error ? error.message : String(error),
    });
  } finally {
    clearTimeout(timeout);
  }

  const text = await response.text();
  let decoded: unknown;
  try {
    decoded = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    decoded = null;
  }

  const body = (decoded ?? {}) as {
    success?: unknown;
    message?: unknown;
    data?: { reference_id?: unknown } | null;
  };
  const apiMessage = typeof body.message === "string" ? body.message : null;

  if (!response.ok) {
    const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
    // 429 and 5xx are transient; 4xx (other than 429) means the payload is the
    // problem and must not be retried unchanged.
    const retryable = response.status === 429 || response.status === 503 || response.status >= 500;
    throw new MailerooError(
      `Maileroo rejected the message with status ${response.status}${apiMessage ? `: ${apiMessage}` : ""}.`,
      {
        httpStatus: response.status,
        retryable,
        retryAfterSeconds: retryAfterSeconds ?? (response.status === 503 ? 30 : null),
        apiMessage,
      },
    );
  }

  if (body.success !== true) {
    throw new MailerooError(apiMessage ?? "Maileroo did not confirm the send.", {
      httpStatus: response.status,
      retryable: false,
      apiMessage,
    });
  }

  const returned = body.data?.reference_id;
  const resolvedReference =
    typeof returned === "string" && isReferenceId(returned) ? returned : referenceId;

  return { referenceId: resolvedReference, httpStatus: response.status, raw: decoded };
}

/* -------------------------------------------------------------------------- */
/* Webhook signature                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Maileroo signs the raw request body with HMAC-SHA256 using the webhook
 * secret and sends the lowercase hex digest in `x-maileroo-signature`.
 */
export async function verifyMailerooSignature(
  rawBody: string,
  signature: string | null,
): Promise<boolean> {
  if (!signature) return false;
  const env = serverEnv();
  const normalized = signature.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.maileroo.webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  return timingSafeEqual(bytesToHex(digest), normalized);
}

