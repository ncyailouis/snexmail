import type { Metadata } from "next";
import Link from "next/link";
import { Mail, Settings, ShieldCheck } from "lucide-react";
import { CreateMailboxForm } from "@/components/mail/create-mailbox-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Button } from "@/components/ui/button";
import { getDb } from "@/lib/db";
import { listMailboxesForUser } from "@/lib/mailboxes";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Mail" };
export const dynamic = "force-dynamic";

export default async function MailIndexPage() {
  const session = await requireSession();
  const mailboxes = await listMailboxesForUser(getDb(), session.user.id);
  const isAdmin = session.user.role === "admin";

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <Mail className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-semibold">Your mailboxes</h1>
            <p className="text-sm text-muted-foreground">Signed in as {session.user.email}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin ? (
            <Button variant="outline" asChild>
              <Link href="/admin">
                <ShieldCheck className="h-4 w-4" />
                Admin
              </Link>
            </Button>
          ) : null}
          <div className="w-36">
            <SignOutButton />
          </div>
        </div>
      </header>

      {mailboxes.length > 0 ? (
        <ul className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {mailboxes.map((mailbox) => (
            <li key={mailbox.id}>
              <Link
                href={`/mail/${mailbox.id}`}
                className="flex h-full flex-col rounded-xl border bg-card p-4 transition-colors hover:bg-accent"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{mailbox.name}</span>
                  {mailbox.unreadCount ? (
                    <span className="rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">
                      {mailbox.unreadCount}
                    </span>
                  ) : null}
                </div>
                <span className="mt-1 truncate text-xs text-muted-foreground">
                  {mailbox.addresses.map((address) => address.address).join(", ") || "No address"}
                </span>
                <span className="mt-3 text-xs capitalize text-muted-foreground">{mailbox.role}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-8 rounded-xl border bg-card p-4 text-sm text-muted-foreground">
          {isAdmin
            ? "No mailbox exists yet. Create the company mailbox below."
            : "You do not have mailbox access yet. Ask your administrator to add you to the company mailbox."}
        </p>
      )}

      {isAdmin ? (
        <section className="rounded-2xl border bg-card p-6">
          <div className="mb-4 flex items-center gap-2">
            <Settings className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-sm font-semibold">
              {mailboxes.length > 0 ? "Create another mailbox" : "Create a mailbox"}
            </h2>
          </div>
          <CreateMailboxForm />
        </section>
      ) : null}
    </div>
  );
}
