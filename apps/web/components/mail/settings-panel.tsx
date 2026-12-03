"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MailboxPermission, MailboxRole } from "@mail/shared";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiFetch } from "@/lib/http-client";
import { formatDate } from "@/lib/format";

interface SettingsResponse {
  settings: {
    signatureHtml: string | null;
    autoReplyEnabled: boolean;
    autoReplySubject: string | null;
    autoReplyBody: string | null;
    retentionDays: number;
    defaultFolderKind: string;
  };
}

interface AddressRow {
  id: string;
  address: string;
  displayName: string | null;
  isPrimary: boolean;
  isActive: boolean;
}

interface MemberRow {
  id: string;
  userId: string;
  role: MailboxRole;
  name: string;
  email: string;
  permissions: MailboxPermission[];
}

interface SenderRow {
  id: string;
  pattern: string;
  reason: string | null;
}

interface LabelRow {
  id: string;
  name: string;
  color: string | null;
  count: number;
}

interface AuditRow {
  id: string;
  action: string;
  actorId: string | null;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
}

const ROLES: MailboxRole[] = ["admin", "member", "readonly"];

export function SettingsPanel({
  mailboxId,
  mailboxName,
  canManage,
}: {
  mailboxId: string;
  mailboxName: string;
  canManage: boolean;
}) {
  const base = `/api/mailboxes/${mailboxId}`;
  const queryClient = useQueryClient();

  const settingsQuery = useQuery({
    queryKey: ["settings", mailboxId],
    queryFn: () => apiFetch<SettingsResponse>(`${base}/settings`),
  });
  const addressesQuery = useQuery({
    queryKey: ["addresses", mailboxId],
    queryFn: () => apiFetch<{ addresses: AddressRow[] }>(`${base}/addresses`),
  });
  const membersQuery = useQuery({
    queryKey: ["members", mailboxId],
    queryFn: () => apiFetch<{ members: MemberRow[] }>(`${base}/members`),
  });
  const blockedQuery = useQuery({
    queryKey: ["senders", mailboxId, "blocked"],
    queryFn: () => apiFetch<{ senders: SenderRow[] }>(`${base}/senders?kind=blocked`),
  });
  const allowedQuery = useQuery({
    queryKey: ["senders", mailboxId, "allowed"],
    queryFn: () => apiFetch<{ senders: SenderRow[] }>(`${base}/senders?kind=allowed`),
  });
  const labelsQuery = useQuery({
    queryKey: ["labels", mailboxId],
    queryFn: () => apiFetch<{ labels: LabelRow[] }>(`${base}/labels`),
  });
  const auditQuery = useQuery({
    queryKey: ["audit", mailboxId],
    queryFn: () => apiFetch<{ logs: AuditRow[] }>(`${base}/audit-logs?limit=50`),
    enabled: canManage,
  });

  const [newAddress, setNewAddress] = useState("");
  const [newAddressName, setNewAddressName] = useState("");

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<MailboxRole>("member");

  const [senderKind, setSenderKind] = useState<"blocked" | "allowed">("blocked");
  const [senderPattern, setSenderPattern] = useState("");
  const [senderReason, setSenderReason] = useState("");

  const [labelName, setLabelName] = useState("");
  const [labelColor, setLabelColor] = useState("#2563eb");

  function refresh(keys: string[]): void {
    for (const key of keys) void queryClient.invalidateQueries({ queryKey: [key, mailboxId] });
  }

  async function addAddress(): Promise<void> {
    try {
      await apiFetch(`${base}/addresses`, {
        method: "POST",
        body: JSON.stringify({
          address: newAddress,
          displayName: newAddressName || undefined,
        }),
      });
      setNewAddress("");
      setNewAddressName("");
      toast.success("Address added");
      refresh(["addresses"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add the address.");
    }
  }

  async function patchAddress(id: string, patch: Record<string, unknown>): Promise<void> {
    try {
      await apiFetch(`${base}/addresses/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
      refresh(["addresses"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the address.");
    }
  }

  async function removeAddress(id: string): Promise<void> {
    if (!window.confirm("Remove this address? Mail sent to it will bounce.")) return;
    try {
      await apiFetch(`${base}/addresses/${id}`, { method: "DELETE" });
      refresh(["addresses"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove the address.");
    }
  }

  async function inviteMember(): Promise<void> {
    try {
      await apiFetch(`${base}/members`, {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });
      setInviteEmail("");
      toast.success("Member added");
      refresh(["members"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add the member.");
    }
  }

  async function patchMember(id: string, patch: Record<string, unknown>): Promise<void> {
    try {
      await apiFetch(`${base}/members/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
      refresh(["members"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the member.");
    }
  }

  async function removeMember(id: string): Promise<void> {
    if (!window.confirm("Remove this member from the mailbox?")) return;
    try {
      await apiFetch(`${base}/members/${id}`, { method: "DELETE" });
      refresh(["members"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove the member.");
    }
  }

  async function addSender(): Promise<void> {
    try {
      await apiFetch(`${base}/senders`, {
        method: "POST",
        body: JSON.stringify({
          kind: senderKind,
          pattern: senderPattern,
          reason: senderReason || undefined,
        }),
      });
      setSenderPattern("");
      setSenderReason("");
      toast.success(senderKind === "blocked" ? "Sender blocked" : "Sender allowed");
      refresh(["senders"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the rule.");
    }
  }

  async function removeSender(kind: "blocked" | "allowed", pattern: string): Promise<void> {
    try {
      await apiFetch(
        `${base}/senders?kind=${kind}&pattern=${encodeURIComponent(pattern)}`,
        { method: "DELETE" },
      );
      refresh(["senders"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove the rule.");
    }
  }

  async function addLabel(): Promise<void> {
    try {
      await apiFetch(`${base}/labels`, {
        method: "POST",
        body: JSON.stringify({ name: labelName, color: labelColor }),
      });
      setLabelName("");
      toast.success("Label created");
      refresh(["labels"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the label.");
    }
  }

  async function removeLabel(id: string): Promise<void> {
    if (!window.confirm("Delete this label? It will be removed from all messages.")) return;
    try {
      await apiFetch(`${base}/labels/${id}`, { method: "DELETE" });
      refresh(["labels"]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the label.");
    }
  }

  const blocked = blockedQuery.data?.senders ?? [];
  const allowed = allowedQuery.data?.senders ?? [];
  const members = membersQuery.data?.members ?? [];

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">{mailboxName} settings</h1>
          <p className="text-sm text-muted-foreground">
            {canManage ? "Changes apply to everyone in this mailbox." : "You have read-only access to these settings."}
          </p>
        </div>
        <Button variant="outline" asChild>
          <a href={`/mail/${mailboxId}`}>Back to mail</a>
        </Button>
      </div>

      <Tabs defaultValue="general" className="space-y-4">
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="addresses">Addresses</TabsTrigger>
          <TabsTrigger value="members">Members</TabsTrigger>
          <TabsTrigger value="senders">Senders</TabsTrigger>
          <TabsTrigger value="labels">Labels</TabsTrigger>
          {canManage ? <TabsTrigger value="audit">Audit log</TabsTrigger> : null}
        </TabsList>

        <TabsContent value="general" className="space-y-4">
          {settingsQuery.data ? (
            <GeneralSettings
              key={settingsQuery.dataUpdatedAt}
              base={base}
              settings={settingsQuery.data.settings}
              canManage={canManage}
              onSaved={() => refresh(["settings"])}
            />
          ) : settingsQuery.isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <p className="text-sm text-muted-foreground">Could not load settings.</p>
          )}
        </TabsContent>

        <TabsContent value="addresses" className="space-y-4">
          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 text-sm font-semibold">Addresses</h2>
            <ul className="space-y-2">
              {(addressesQuery.data?.addresses ?? []).map((address) => (
                <li key={address.id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{address.address}</p>
                    <p className="text-xs text-muted-foreground">
                      {address.displayName || "No display name"}
                      {!address.isActive ? " · inactive" : ""}
                    </p>
                  </div>
                  {address.isPrimary ? <Badge variant="secondary">Primary</Badge> : null}
                  {canManage ? (
                    <div className="flex gap-1">
                      {!address.isPrimary && address.isActive ? (
                        <Button size="sm" variant="outline" onClick={() => void patchAddress(address.id, { isPrimary: true })}>
                          Make primary
                        </Button>
                      ) : null}
                      {address.isActive && !address.isPrimary ? (
                        <Button size="sm" variant="outline" onClick={() => void patchAddress(address.id, { isActive: false })}>
                          Deactivate
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={() => void removeAddress(address.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>

          {canManage ? (
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-3 text-sm font-semibold">Add an address</h2>
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
                <Input
                  value={newAddress}
                  onChange={(event) => setNewAddress(event.target.value)}
                  placeholder="team@your-domain"
                  aria-label="Address"
                />
                <Input
                  value={newAddressName}
                  onChange={(event) => setNewAddressName(event.target.value)}
                  placeholder="Display name (optional)"
                  aria-label="Display name"
                />
                <Button onClick={addAddress} disabled={!newAddress}>
                  <Plus className="h-4 w-4" />
                  Add
                </Button>
              </div>
            </section>
          ) : null}
        </TabsContent>

        <TabsContent value="members" className="space-y-4">
          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 text-sm font-semibold">Members</h2>
            <ul className="space-y-2">
              {members.map((member) => (
                <li key={member.id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{member.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                  </div>
                  {member.role === "owner" ? (
                    <Badge>Owner</Badge>
                  ) : canManage ? (
                    <>
                      <Select
                        className="h-8 w-32"
                        value={member.role}
                        onChange={(event) => void patchMember(member.id, { role: event.target.value })}
                      >
                        {ROLES.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </Select>
                      <Button size="sm" variant="ghost" onClick={() => void removeMember(member.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  ) : (
                    <Badge variant="secondary">{member.role}</Badge>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {canManage ? (
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-3 text-sm font-semibold">Add a member</h2>
              <p className="mb-3 text-xs text-muted-foreground">
                The person must already have a SNexMail account.
              </p>
              <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
                <Input
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  placeholder="person@example.com"
                  aria-label="Member email"
                />
                <Select className="w-36" value={inviteRole} onChange={(event) => setInviteRole(event.target.value as MailboxRole)}>
                  {ROLES.map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </Select>
                <Button onClick={inviteMember} disabled={!inviteEmail}>
                  <Plus className="h-4 w-4" />
                  Add
                </Button>
              </div>
            </section>
          ) : null}
        </TabsContent>

        <TabsContent value="senders" className="space-y-4">
          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 text-sm font-semibold">Blocked senders</h2>
            {blocked.length === 0 ? (
              <p className="text-sm text-muted-foreground">No blocked senders.</p>
            ) : (
              <ul className="space-y-2">
                {blocked.map((sender) => (
                  <li key={sender.id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <span className="flex-1 truncate">{sender.pattern}</span>
                    {canManage ? (
                      <Button size="sm" variant="ghost" onClick={() => void removeSender("blocked", sender.pattern)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 text-sm font-semibold">Allowed senders</h2>
            {allowed.length === 0 ? (
              <p className="text-sm text-muted-foreground">No allowed senders.</p>
            ) : (
              <ul className="space-y-2">
                {allowed.map((sender) => (
                  <li key={sender.id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <span className="flex-1 truncate">{sender.pattern}</span>
                    {canManage ? (
                      <Button size="sm" variant="ghost" onClick={() => void removeSender("allowed", sender.pattern)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {canManage ? (
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-3 text-sm font-semibold">Add a rule</h2>
              <div className="grid gap-3 sm:grid-cols-[auto_1fr_1fr_auto]">
                <Select
                  className="w-32"
                  value={senderKind}
                  onChange={(event) => setSenderKind(event.target.value as "blocked" | "allowed")}
                >
                  <option value="blocked">Block</option>
                  <option value="allowed">Allow</option>
                </Select>
                <Input
                  value={senderPattern}
                  onChange={(event) => setSenderPattern(event.target.value)}
                  placeholder="billing@example.com or example.com"
                  aria-label="Sender pattern"
                />
                <Input
                  value={senderReason}
                  onChange={(event) => setSenderReason(event.target.value)}
                  placeholder="Reason (optional)"
                  aria-label="Reason"
                />
                <Button onClick={addSender} disabled={!senderPattern}>
                  <Plus className="h-4 w-4" />
                  Add
                </Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Domain rules also match subdomains. A block always wins over an allow.
              </p>
            </section>
          ) : null}
        </TabsContent>

        <TabsContent value="labels" className="space-y-4">
          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 text-sm font-semibold">Labels</h2>
            {labelsQuery.data?.labels.length === 0 ? (
              <p className="text-sm text-muted-foreground">No labels yet.</p>
            ) : (
              <ul className="space-y-2">
                {(labelsQuery.data?.labels ?? []).map((label) => (
                  <li key={label.id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: label.color ?? "var(--muted-foreground)" }}
                    />
                    <span className="flex-1 truncate">{label.name}</span>
                    <span className="text-xs text-muted-foreground">{label.count}</span>
                    {canManage ? (
                      <Button size="sm" variant="ghost" onClick={() => void removeLabel(label.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 text-sm font-semibold">Create a label</h2>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
              <Input
                value={labelName}
                onChange={(event) => setLabelName(event.target.value)}
                placeholder="Receipts"
                aria-label="Label name"
              />
              <input
                type="color"
                value={labelColor}
                onChange={(event) => setLabelColor(event.target.value)}
                className="h-9 w-14 cursor-pointer rounded-md border bg-card p-1"
                aria-label="Label colour"
              />
              <Button onClick={addLabel} disabled={!labelName}>
                <Plus className="h-4 w-4" />
                Create
              </Button>
            </div>
          </section>
        </TabsContent>

        {canManage ? (
          <TabsContent value="audit">
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-3 text-sm font-semibold">Recent activity</h2>
              {auditQuery.isLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (auditQuery.data?.logs.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">No audit entries yet.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {(auditQuery.data?.logs ?? []).map((entry) => (
                    <li key={entry.id} className="flex flex-wrap items-baseline gap-2 py-2">
                      <span className="font-medium">{entry.action}</span>
                      {entry.targetType ? (
                        <span className="text-xs text-muted-foreground">{entry.targetType}</span>
                      ) : null}
                      <span className="ml-auto text-xs text-muted-foreground">
                        {formatDate(entry.createdAt)}
                      </span>
                      {entry.metadata ? (
                        <pre className="w-full overflow-x-auto text-[11px] text-muted-foreground">
                          {JSON.stringify(entry.metadata)}
                        </pre>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

function GeneralSettings({
  base,
  settings,
  canManage,
  onSaved,
}: {
  base: string;
  settings: SettingsResponse["settings"];
  canManage: boolean;
  onSaved: () => void;
}) {
  const [signature, setSignature] = useState(settings.signatureHtml ?? "");
  const [saving, setSaving] = useState(false);

  async function save(): Promise<void> {
    setSaving(true);
    try {
      // Only fields that are actually applied by the send pipeline are exposed
      // here. Auto-reply, retention and a default-folder override are stored in
      // the schema but not yet wired, so they are deliberately not shown.
      await apiFetch(`${base}/settings`, {
        method: "PATCH",
        body: JSON.stringify({ signatureHtml: signature || null }),
      });
      toast.success("Signature saved");
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the signature.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="rounded-xl border bg-card p-4">
        <h2 className="mb-1 text-sm font-semibold">Signature</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          Appended to messages sent from this mailbox. HTML is sanitised before it is added.
        </p>
        <Textarea
          value={signature}
          onChange={(event) => setSignature(event.target.value)}
          placeholder="— Sent from SNexMail"
          disabled={!canManage}
        />
      </section>

      {canManage ? (
        <Button onClick={save} disabled={saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Save signature
        </Button>
      ) : null}
    </>
  );
}
