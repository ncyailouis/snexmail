import { and, asc, eq, isNull } from "drizzle-orm";
import { contacts } from "@mail/database";
import { contactCreateSchema, jsonOk, newId, normalizeEmail } from "@mail/shared";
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

export const GET = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;

  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId);
  if (!access.ok) return access.response;

  const query = new URL(request.url).searchParams.get("q")?.trim().toLowerCase() ?? "";

  const rows = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.mailboxId, mailboxId), isNull(contacts.deletedAt)))
    .orderBy(asc(contacts.name), asc(contacts.email))
    .limit(500);

  const filtered = query
    ? rows.filter(
        (row) =>
          row.email.toLowerCase().includes(query) || (row.name ?? "").toLowerCase().includes(query),
      )
    : rows;

  return jsonOk({
    contacts: filtered.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      notes: row.notes,
      lastContactedAt: row.lastContactedAt?.toISOString() ?? null,
    })),
  });
});

export const POST = withApi<Ctx>(async (request, { params }) => {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const crossSite = await requireJsonSameOrigin(request);
  if (crossSite) return crossSite;

  const { mailboxId } = await params;
  const body = await parseJsonBody(request, contactCreateSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const access = await requireMailboxAccess(db, user.id, mailboxId, "send");
  if (!access.ok) return access.response;

  const email = normalizeEmail(body.data.email);
  const existing = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.mailboxId, mailboxId), eq(contacts.email, email)))
    .limit(1);
  if (existing.length > 0) {
    return Response.json(
      { error: { code: "conflict", message: "That contact already exists." } },
      { status: 409 },
    );
  }

  const id = newId();
  await db.insert(contacts).values({
    id,
    mailboxId,
    name: body.data.name ?? null,
    email,
    notes: body.data.notes ?? null,
  });

  const meta = requestMeta(request);
  await recordAudit(db, {
    mailboxId,
    actorId: user.id,
    action: "contact.created",
    targetType: "contact",
    targetId: id,
    metadata: { email },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return jsonOk({ id }, { status: 201 });
});
