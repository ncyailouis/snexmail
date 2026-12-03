import { and, asc, eq } from "drizzle-orm";
import { allowedSenders, blockedSenders } from "@mail/database";
import {
  canonicalSenderPattern,
  jsonOk,
  newId,
  normalizeSenderPattern,
} from "@mail/shared";
import { z } from "zod";
import {
  isResponse,
  parseJsonBody,
  requestMeta,
  requireApiUser,
  requireJsonSameOrigin,
  withApi,
} from "@/lib/api";
import { recordAudit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";

type Ctx = { params: Promise<{ mailboxId: string }> };

export const dynamic = "force-dynamic";

const kindSchema = z.enum(["blocked", "allowed"]);

const createSchema = z.object({
  kind: kindSchema,
  pattern: z.string().trim().min(3).max(254),
  reason: z.string().trim().max(500).optional(),
});

export const GET = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const kindParam = new URL(request.url).searchParams.get("kind");
  const kind = kindParam === "allowed" || kindParam === "blocked" ? kindParam : "blocked";

  if (kind === "blocked") {
    const rows = await db
      .select({ id: blockedSenders.id, pattern: blockedSenders.pattern, reason: blockedSenders.reason, createdAt: blockedSenders.createdAt })
      .from(blockedSenders)
      .where(eq(blockedSenders.mailboxId, mailboxId))
      .orderBy(asc(blockedSenders.createdAt));
    return jsonOk({ kind, senders: rows });
  }

  const rows = await db
    .select({ id: allowedSenders.id, pattern: allowedSenders.pattern, reason: allowedSenders.reason, createdAt: allowedSenders.createdAt })
    .from(allowedSenders)
    .where(eq(allowedSenders.mailboxId, mailboxId))
    .orderBy(asc(allowedSenders.createdAt));
  return jsonOk({ kind, senders: rows });
});

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, createSchema);
  if (!body.ok) return body.response;

  const normalized = normalizeSenderPattern(body.data.pattern);
  if (!normalized) {
    return Response.json(
      { error: { code: "unprocessable", message: "Use a full address or a domain, for example billing@example.com or example.com." } },
      { status: 422 },
    );
  }

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const pattern = canonicalSenderPattern(body.data.pattern);
  const id = newId();

  if (body.data.kind === "blocked") {
    const existing = await db
      .select({ id: blockedSenders.id })
      .from(blockedSenders)
      .where(and(eq(blockedSenders.mailboxId, mailboxId), eq(blockedSenders.pattern, pattern)))
      .limit(1);
    if (existing.length > 0) return conflict();
    await db.insert(blockedSenders).values({
      id,
      mailboxId,
      pattern,
      reason: body.data.reason ?? null,
      createdBy: user.id,
    });
  } else {
    const existing = await db
      .select({ id: allowedSenders.id })
      .from(allowedSenders)
      .where(and(eq(allowedSenders.mailboxId, mailboxId), eq(allowedSenders.pattern, pattern)))
      .limit(1);
    if (existing.length > 0) return conflict();
    await db.insert(allowedSenders).values({
      id,
      mailboxId,
      pattern,
      reason: body.data.reason ?? null,
      createdBy: user.id,
    });
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: `sender.${body.data.kind}_added`,
    targetType: "sender_rule",
    targetId: id,
    metadata: { pattern, kind: normalized.kind },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ id, pattern }, { status: 201 });
});

export const DELETE = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const url = new URL(request.url);
  const kindParam = url.searchParams.get("kind");
  const kindParsed = kindSchema.safeParse(kindParam);
  const patternRaw = url.searchParams.get("pattern") ?? "";
  const normalized = normalizeSenderPattern(patternRaw);

  if (!kindParsed.success || !normalized) {
    return Response.json(
      { error: { code: "bad_request", message: "kind (blocked|allowed) and a valid pattern are required." } },
      { status: 400 },
    );
  }

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "manage_mailbox");
  if (!access.ok) return access.response;

  const pattern = canonicalSenderPattern(patternRaw);
  if (kindParsed.data === "blocked") {
    await db
      .delete(blockedSenders)
      .where(and(eq(blockedSenders.mailboxId, mailboxId), eq(blockedSenders.pattern, pattern)));
  } else {
    await db
      .delete(allowedSenders)
      .where(and(eq(allowedSenders.mailboxId, mailboxId), eq(allowedSenders.pattern, pattern)));
  }

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: `sender.${kindParsed.data}_removed`,
    targetType: "sender_rule",
    metadata: { pattern },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
});

function conflict(): Response {
  return Response.json(
    { error: { code: "conflict", message: "That rule already exists." } },
    { status: 409 },
  );
}
