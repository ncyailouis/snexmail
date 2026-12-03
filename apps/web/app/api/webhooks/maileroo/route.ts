import { eq } from "drizzle-orm";
import { emailEvents, sendingLogs, webhookEvents } from "@mail/database";
import { jsonOk, newId } from "@mail/shared";
import { getDb } from "@/lib/db";
import { verifyMailerooSignature } from "@/lib/maileroo";

/**
 * Maileroo delivery webhook.
 *
 * Security and idempotency rules:
 *  - The raw body is verified with HMAC-SHA256 before any event is applied.
 *  - `(provider, delivery_id)` is unique; retries do not duplicate events.
 *  - A failed attempt leaves `processed_at` NULL, so a retry with the same
 *    delivery id can still be processed.
 *  - Invalid signatures are recorded for investigation but never applied.
 */

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_STORED_PAYLOAD = 64_000;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function nested(body: Record<string, unknown>, key: string): unknown {
  const data = body.data;
  return data && typeof data === "object" ? (data as Record<string, unknown>)[key] : undefined;
}

function parseOccurredAt(value: unknown): Date {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value > 10_000_000_000 ? value : value * 1000);
  }
  if (typeof value === "string") {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      return new Date(numeric > 10_000_000_000 ? numeric : numeric * 1000);
    }
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date();
}

function statusForEvent(eventType: string): "accepted" | "failed" | "sending" | null {
  const normalized = eventType.toLowerCase();
  if (normalized.includes("fail") || normalized.includes("reject") || normalized.includes("bounce")) {
    return "failed";
  }
  if (normalized.includes("defer")) return "sending";
  if (
    normalized.includes("accept") ||
    normalized.includes("deliver") ||
    normalized.includes("open") ||
    normalized.includes("click") ||
    normalized.includes("complain")
  ) {
    return "accepted";
  }
  return null;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function POST(request: Request): Promise<Response> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return Response.json(
      { error: { code: "payload_too_large", message: "Payload too large." } },
      { status: 413 },
    );
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return Response.json(
      { error: { code: "payload_too_large", message: "Payload too large." } },
      { status: 413 },
    );
  }

  const signature = request.headers.get("x-maileroo-signature");
  const signatureValid = await verifyMailerooSignature(raw, signature);

  let body: Record<string, unknown> = {};
  let parseError: string | null = null;
  try {
    const decoded = JSON.parse(raw) as unknown;
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      parseError = "Payload is not a JSON object.";
    } else {
      body = decoded as Record<string, unknown>;
    }
  } catch {
    parseError = "Payload is not valid JSON.";
  }

  if (parseError && !signatureValid) {
    return Response.json({ error: { code: "bad_request", message: parseError } }, { status: 400 });
  }

  const deliveryId =
    request.headers.get("x-maileroo-delivery-id") ??
    text(body.delivery_id) ??
    text(body.deliveryId) ??
    text(body.event_id) ??
    text(body.id) ??
    (await sha256Hex(raw));

  const eventType =
    text(body.event) ?? text(body.event_type) ?? text(body.type) ?? text(body.status) ?? "unknown";
  const referenceId =
    text(body.reference_id) ?? text(body.referenceId) ?? text(nested(body, "reference_id"));
  const recipient =
    text(body.recipient) ?? text(body.email) ?? text(body.to) ?? text(nested(body, "recipient"));
  const providerEventId = text(body.event_id) ?? text(body.id) ?? deliveryId;
  const occurredAt = parseOccurredAt(body.timestamp ?? body.occurred_at ?? body.created_at ?? body.date);
  const storedPayload = raw.slice(0, MAX_STORED_PAYLOAD);

  const db = getDb();
  const inserted = await db
    .insert(webhookEvents)
    .values({
      id: newId(),
      provider: "maileroo",
      deliveryId,
      eventType,
      signatureValid,
      payload: storedPayload,
    })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });

  const webhookRowId =
    inserted[0]?.id ??
    (
      await db
        .select({ id: webhookEvents.id, processedAt: webhookEvents.processedAt })
        .from(webhookEvents)
        .where(eq(webhookEvents.deliveryId, deliveryId))
        .limit(1)
    )[0]?.id;

  if (!signatureValid) {
    return Response.json(
      { error: { code: "unauthorized", message: "Invalid webhook signature." } },
      { status: 401 },
    );
  }

  if (!webhookRowId) {
    return Response.json({ error: { code: "internal_error", message: "Could not record event." } }, { status: 500 });
  }

  if (inserted.length === 0) {
    const existing = await db
      .select({ processedAt: webhookEvents.processedAt })
      .from(webhookEvents)
      .where(eq(webhookEvents.id, webhookRowId))
      .limit(1);
    if (existing[0]?.processedAt) {
      return jsonOk({ received: true, duplicate: true });
    }
  }

  try {
    const logs = referenceId
      ? await db
          .select({
            id: sendingLogs.id,
            status: sendingLogs.status,
            messageId: sendingLogs.messageId,
          })
          .from(sendingLogs)
          .where(eq(sendingLogs.referenceId, referenceId))
          .limit(1)
      : [];
    const log = logs[0];

    await db
      .insert(emailEvents)
      .values({
        id: newId(),
        messageId: log?.messageId ?? null,
        referenceId,
        providerEventId,
        eventType,
        recipient,
        occurredAt,
        payload: storedPayload,
      })
      .onConflictDoNothing();

    const nextStatus = statusForEvent(eventType);
    if (log && nextStatus && log.status !== nextStatus) {
      await db
        .update(sendingLogs)
        .set({ status: nextStatus, updatedAt: new Date() })
        .where(eq(sendingLogs.id, log.id));
    }

    await db
      .update(webhookEvents)
      .set({ processedAt: new Date(), processingError: null })
      .where(eq(webhookEvents.id, webhookRowId));

    return jsonOk({ received: true });
  } catch (error) {
    await db
      .update(webhookEvents)
      .set({ processingError: (error instanceof Error ? error.message : String(error)).slice(0, 1_000) })
      .where(eq(webhookEvents.id, webhookRowId))
      .catch(() => undefined);

    return Response.json(
      { error: { code: "internal_error", message: "Could not process event." } },
      { status: 500 },
    );
  }
}
