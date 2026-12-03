"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Plus, ShieldCheck, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { apiFetch } from "@/lib/http-client";

interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: "user" | "admin";
  emailVerified: boolean;
  banned: boolean;
  createdAt: string;
  memberships: Array<{ memberId: string; mailboxId: string; mailboxName: string; role: string }>;
}

interface AdminMailbox {
  id: string;
  name: string;
  slug: string;
  addresses: string[];
  memberCount: number;
}

export function AdminPanel({ currentUserId }: { currentUserId: string }) {
  const queryClient = useQueryClient();
  const router = useRouter();

  const usersQuery = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => apiFetch<{ users: AdminUser[] }>("/api/admin/users"),
  });
  const mailboxesQuery = useQuery({
    queryKey: ["admin", "mailboxes"],
    queryFn: () => apiFetch<{ mailboxes: AdminMailbox[] }>("/api/admin/mailboxes"),
  });

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"user" | "admin">("user");
  const [mailboxId, setMailboxId] = useState("");
  const [mailboxRole, setMailboxRole] = useState<"admin" | "member" | "readonly">("member");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mailboxes = mailboxesQuery.data?.mailboxes ?? [];
  const users = usersQuery.data?.users ?? [];

  function refresh(): void {
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "mailboxes"] });
  }

  async function createUser(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      await apiFetch("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({
          name,
          email,
          password,
          role,
          mailboxId: mailboxId || undefined,
          mailboxRole,
        }),
      });
      toast.success("Account created");
      setName("");
      setEmail("");
      setPassword("");
      setMailboxId("");
      refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the account.");
    } finally {
      setPending(false);
    }
  }

  async function resetPassword(target: AdminUser): Promise<void> {
    const next = window.prompt(`New password for ${target.email}`);
    if (!next) return;
    try {
      await apiFetch(`/api/admin/users/${target.id}`, {
        method: "PATCH",
        body: JSON.stringify({ password: next }),
      });
      if (target.id === currentUserId) {
        toast.success("Password updated. Sign in again with the new password.");
        router.push("/login");
        router.refresh();
        return;
      }
      toast.success("Password reset; existing sessions were signed out");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not reset the password.");
    }
  }

  async function changeRole(target: AdminUser, nextRole: "user" | "admin"): Promise<void> {
    try {
      await apiFetch(`/api/admin/users/${target.id}`, {
        method: "PATCH",
        body: JSON.stringify({ role: nextRole }),
      });
      toast.success("Role updated");
      refresh();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not update the role.");
    }
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-semibold">Administration</h1>
            <p className="text-sm text-muted-foreground">
              Create company accounts and grant mailbox access. Public registration is disabled.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <Link href="/mail">Back to mail</Link>
          </Button>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
        <section className="h-fit rounded-2xl border bg-card p-5">
          <div className="mb-4 flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-sm font-semibold">Create an account</h2>
          </div>

          <form onSubmit={createUser} className="space-y-3" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="admin-name">Name</Label>
              <Input id="admin-name" value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admin-email">Email address</Label>
              <Input
                id="admin-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="member@your-domain"
              />
              <p className="text-xs text-muted-foreground">
                Used to sign in. If it is on your mail domain, it is also added as an address on
                the selected mailbox.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admin-password">Password</Label>
              <Input
                id="admin-password"
                type="text"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 10 chars, upper/lower and a number"
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admin-role">Platform role</Label>
              <Select
                id="admin-role"
                value={role}
                onChange={(event) => setRole(event.target.value as "user" | "admin")}
              >
                <option value="user">User</option>
                <option value="admin">Administrator</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admin-mailbox">Mailbox access</Label>
              <Select
                id="admin-mailbox"
                value={mailboxId}
                onChange={(event) => setMailboxId(event.target.value)}
              >
                <option value="">No mailbox yet</option>
                {mailboxes.map((mailbox) => (
                  <option key={mailbox.id} value={mailbox.id}>
                    {mailbox.name} · {mailbox.addresses[0] ?? mailbox.slug}
                  </option>
                ))}
              </Select>
            </div>
            {mailboxId ? (
              <div className="space-y-1.5">
                <Label htmlFor="admin-mailbox-role">Mailbox role</Label>
                <Select
                  id="admin-mailbox-role"
                  value={mailboxRole}
                  onChange={(event) =>
                    setMailboxRole(event.target.value as "admin" | "member" | "readonly")
                  }
                >
                  <option value="member">Member (read + send)</option>
                  <option value="admin">Admin (manage mailbox and members)</option>
                  <option value="readonly">Read only</option>
                </Select>
              </div>
            ) : null}

            {error ? (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {error}
              </div>
            ) : null}

            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Create account
            </Button>
          </form>
        </section>

        <section className="rounded-2xl border bg-card p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Accounts</h2>
            <span className="text-xs text-muted-foreground">{users.length} total</span>
          </div>

          {usersQuery.isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : usersQuery.isError ? (
            <p className="text-sm text-destructive">Could not load accounts.</p>
          ) : (
            <ul className="divide-y">
              {users.map((entry) => (
                <li key={entry.id} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {entry.name}
                        {entry.id === currentUserId ? " (you)" : ""}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">{entry.email}</p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge variant={entry.role === "admin" ? "default" : "secondary"}>
                          {entry.role}
                        </Badge>
                        {entry.memberships.map((membership) => (
                          <Badge key={membership.memberId} variant="outline">
                            {membership.mailboxName} · {membership.role}
                          </Badge>
                        ))}
                        {entry.memberships.length === 0 ? (
                          <Badge variant="outline">no mailbox</Badge>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      {entry.id !== currentUserId ? (
                        <Select
                          className="h-8 w-28 text-xs"
                          value={entry.role}
                          onChange={(event) => void changeRole(entry, event.target.value as "user" | "admin")}
                        >
                          <option value="user">user</option>
                          <option value="admin">admin</option>
                        </Select>
                      ) : null}
                      <Button size="sm" variant="outline" onClick={() => void resetPassword(entry)}>
                        <KeyRound className="h-3.5 w-3.5" />
                        Reset password
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
