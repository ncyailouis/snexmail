import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MailApp } from "@/components/mail/mail-app";
import { getDb } from "@/lib/db";
import { listMailboxesForUser, requireMailboxAccess } from "@/lib/mailboxes";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Mailbox" };

export default async function MailboxPage({
  params,
}: {
  params: Promise<{ mailboxId: string }>;
}) {
  const session = await requireSession();
  const { mailboxId } = await params;
  const db = getDb();
  const access = await requireMailboxAccess(db, session.user.id, mailboxId);
  if (!access.ok) notFound();

  const mailboxes = await listMailboxesForUser(db, session.user.id);
  const mailbox = mailboxes.find((entry) => entry.id === mailboxId);
  if (!mailbox) notFound();

  return <MailApp mailbox={mailbox} mailboxes={mailboxes} user={session.user} />;
}
