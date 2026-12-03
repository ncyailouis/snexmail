"use client";

import {
  findInvalidAddresses,
  formatAddress,
  parseAddressList,
  type MailboxSummary,
  type MessageAddress,
} from "@mail/shared";
import { Loader2, Paperclip, Send, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { apiFetch } from "@/lib/http-client";
import { formatBytes } from "@/lib/format";

export interface ComposeSeed {
  draftId?: string;
  to?: MessageAddress[];
  cc?: MessageAddress[];
  bcc?: MessageAddress[];
  subject?: string;
  text?: string;
  inReplyTo?: string | null;
  references?: string[];
  fromAddressId?: string | null;
  replyToMessageId?: string;
}

interface ComposeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mailbox: MailboxSummary;
  seed: ComposeSeed | null;
  onSent: (messageId: string) => void;
  onDraftSaved: () => void;
}

function joinAddresses(list: MessageAddress[] | undefined): string {
  return (list ?? []).map((entry) => formatAddress(entry)).join(", ");
}

const MAX_FILE_BYTES = 15 * 1024 * 1024;

export function ComposeDialog(props: ComposeDialogProps) {
  const primary = props.mailbox.addresses.find((address) => address.isPrimary) ?? props.mailbox.addresses[0];
  const seedKey = props.seed ? JSON.stringify(props.seed) : "new";

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-2xl">
        {props.open ? (
          <ComposeForm key={seedKey} {...props} primaryAddressId={primary?.id ?? ""} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ComposeForm({
  onOpenChange,
  mailbox,
  seed,
  onSent,
  onDraftSaved,
  primaryAddressId,
}: ComposeDialogProps & { primaryAddressId: string }) {
  const [to, setTo] = useState(() => joinAddresses(seed?.to));
  const [cc, setCc] = useState(() => joinAddresses(seed?.cc));
  const [bcc, setBcc] = useState(() => joinAddresses(seed?.bcc));
  const [showCc, setShowCc] = useState(() => Boolean(seed?.cc?.length || seed?.bcc?.length));
  const [subject, setSubject] = useState(() => seed?.subject ?? "");
  const [text, setText] = useState(() => seed?.text ?? "");
  const [fromAddressId, setFromAddressId] = useState(() => seed?.fromAddressId ?? primaryAddressId);
  const [files, setFiles] = useState<File[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function uploadFiles(): Promise<
    Array<{ key: string; filename: string; contentType: string; sizeBytes: number }>
  > {
    const refs: Array<{ key: string; filename: string; contentType: string; sizeBytes: number }> = [];
    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) {
        throw new Error(`"${file.name}" is larger than 15 MiB.`);
      }
      const target = await apiFetch<{ key: string; uploadUrl: string }>(
        `/api/mailboxes/${mailbox.id}/attachments`,
        {
          method: "POST",
          body: JSON.stringify({
            filename: file.name,
            contentType: file.type || "application/octet-stream",
            sizeBytes: file.size,
          }),
        },
      );
      const upload = await fetch(target.uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "content-type": file.type || "application/octet-stream" },
      });
      if (!upload.ok) {
        throw new Error(
          `Uploading "${file.name}" failed (${upload.status}). The R2 bucket must allow PUT from this origin.`,
        );
      }
      refs.push({
        key: target.key,
        filename: file.name,
        contentType: file.type || "application/octet-stream",
        sizeBytes: file.size,
      });
    }
    return refs;
  }

  function parseRecipients(value: string): MessageAddress[] {
    return parseAddressList(value).map((entry) => ({ name: entry.name, email: entry.email }));
  }

  async function handleSend(): Promise<void> {
    setError(null);
    const invalid = [
      ...findInvalidAddresses(to),
      ...findInvalidAddresses(cc),
      ...findInvalidAddresses(bcc),
    ];
    if (invalid.length > 0) {
      setError(`Check these addresses: ${invalid.join(", ")}`);
      return;
    }
    const toList = parseRecipients(to);
    if (toList.length === 0) {
      setError("Add at least one recipient.");
      return;
    }
    if (subject.trim().length === 0) {
      setError("Add a subject.");
      return;
    }

    setPending(true);
    try {
      const attachments = await uploadFiles();
      const result = await apiFetch<{ messageId: string }>(`/api/mailboxes/${mailbox.id}/send`, {
        method: "POST",
        body: JSON.stringify({
          fromAddressId: fromAddressId || undefined,
          to: toList,
          cc: parseRecipients(cc),
          bcc: parseRecipients(bcc),
          subject: subject.trim(),
          text,
          inReplyTo: seed?.inReplyTo ?? undefined,
          references: seed?.references,
          draftId: seed?.draftId,
          attachments,
        }),
      });
      toast.success("Message sent");
      onSent(result.messageId);
      onOpenChange(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not send the message.");
    } finally {
      setPending(false);
    }
  }

  async function handleSaveDraft(): Promise<void> {
    setError(null);
    setPending(true);
    try {
      const payload = {
        to: parseRecipients(to),
        cc: parseRecipients(cc),
        bcc: parseRecipients(bcc),
        subject,
        text,
        inReplyTo: seed?.inReplyTo ?? undefined,
        fromAddressId: fromAddressId || undefined,
      };
      if (seed?.draftId) {
        await apiFetch(`/api/mailboxes/${mailbox.id}/drafts/${seed.draftId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch(`/api/mailboxes/${mailbox.id}/drafts`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      toast.success("Draft saved");
      onDraftSaved();
      onOpenChange(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the draft.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{seed?.draftId ? "Edit draft" : seed?.replyToMessageId ? "Reply" : "New message"}</DialogTitle>
        <DialogDescription>
          Messages are delivered through Maileroo. Attachments are uploaded directly to private storage.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="compose-from">From</Label>
          <Select
            id="compose-from"
            value={fromAddressId}
            onChange={(event) => setFromAddressId(event.target.value)}
          >
            {mailbox.addresses.map((address) => (
              <option key={address.id} value={address.id}>
                {address.displayName ? `${address.displayName} <${address.address}>` : address.address}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="compose-to">To</Label>
            <button
              type="button"
              className="text-xs text-muted-foreground hover:underline"
              onClick={() => setShowCc((value) => !value)}
            >
              {showCc ? "Hide Cc/Bcc" : "Add Cc/Bcc"}
            </button>
          </div>
          <Input
            id="compose-to"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            placeholder="name@example.com, other@example.com"
            autoComplete="off"
          />
        </div>

        {showCc ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="compose-cc">Cc</Label>
              <Input id="compose-cc" value={cc} onChange={(event) => setCc(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="compose-bcc">Bcc</Label>
              <Input id="compose-bcc" value={bcc} onChange={(event) => setBcc(event.target.value)} />
            </div>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="compose-subject">Subject</Label>
          <Input
            id="compose-subject"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            maxLength={255}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="compose-body">Message</Label>
          <Textarea
            id="compose-body"
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="min-h-48 resize-y"
            placeholder="Write your message…"
          />
        </div>

        <div className="space-y-2">
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <Paperclip className="h-4 w-4" />
            Attach files
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const selected = Array.from(event.target.files ?? []);
                setFiles((current) => [...current, ...selected].slice(0, 20));
                event.target.value = "";
              }}
            />
          </label>
          {files.length > 0 ? (
            <ul className="space-y-1">
              {files.map((file, index) => (
                <li
                  key={`${file.name}-${index}`}
                  className="flex items-center justify-between rounded-md border bg-muted/40 px-2 py-1 text-xs"
                >
                  <span className="truncate">
                    {file.name} · {formatBytes(file.size)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {error ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {error}
          </div>
        ) : null}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={handleSaveDraft} disabled={pending}>
          Save draft
        </Button>
        <Button onClick={handleSend} disabled={pending}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          Send
        </Button>
      </DialogFooter>
    </>
  );
}
