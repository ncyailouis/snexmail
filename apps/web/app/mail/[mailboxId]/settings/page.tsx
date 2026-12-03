import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SettingsPanel } from "@/components/mail/settings-panel";
import { getDb } from "@/lib/db";
import { requireMailboxAccess } from "@/lib/mailboxes";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Mailbox settings" };

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ mailboxId: string }>;
}) {
  const session = await requireSession();
  const { mailboxId } = await params;
  const access = await requireMailboxAccess(getDb(), session.user.id, mailboxId);
  if (!access.ok) notFound();

  return (
    <SettingsPanel
      mailboxId={mailboxId}
      mailboxName={access.access.mailbox.name}
      canManage={access.access.permissions.includes("manage_mailbox")}
    />
  );
}
