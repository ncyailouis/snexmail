"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  SYSTEM_FOLDER_KINDS,
  type MailboxSummary,
  type MessageDetail,
  type MessageSummary,
  type SessionUser,
  type SystemFolderKind,
} from "@mail/shared";
import {
  AlertOctagon,
  Archive,
  ArrowLeft,
  ChevronDown,
  Download,
  FileText,
  Inbox,
  Loader2,
  Mail,
  MailOpen,
  Menu,
  Paperclip,
  PenSquare,
  Plus,
  RefreshCw,
  Reply,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ComposeDialog, type ComposeSeed } from "@/components/mail/compose-dialog";
import { MessageBody } from "@/components/mail/message-body";
import { apiFetch } from "@/lib/http-client";
import { cn } from "@/lib/cn";
import { formatBytes, formatDate, formatShortDate, initials } from "@/lib/format";

interface FolderRow {
  id: string;
  name: string;
  kind: string;
  isSystem: boolean;
  sortOrder: number;
  total: number;
  unread: number;
}

interface LabelRow {
  id: string;
  name: string;
  color: string | null;
  count: number;
}

interface DraftRow {
  id: string;
  to: Array<{ name: string | null; email: string }>;
  cc: Array<{ name: string | null; email: string }>;
  bcc: Array<{ name: string | null; email: string }>;
  subject: string;
  text: string | null;
  html: string | null;
  inReplyTo: string | null;
  fromAddressId: string | null;
  updatedAt: string;
}

const FOLDER_ICONS: Record<string, typeof Inbox> = {
  inbox: Inbox,
  sent: Send,
  drafts: FileText,
  spam: AlertOctagon,
  archive: Archive,
  trash: Trash2,
  custom: Tag,
};

const TITLES: Record<string, string> = {
  inbox: "Inbox",
  sent: "Sent",
  drafts: "Drafts",
  spam: "Spam",
  archive: "Archive",
  trash: "Trash",
};

export function MailApp({
  mailbox,
  mailboxes,
  user,
}: {
  mailbox: MailboxSummary;
  mailboxes: MailboxSummary[];
  user: SessionUser;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const folderIdParam = searchParams.get("folderId");
  const labelIdParam = searchParams.get("label");
  const messageId = searchParams.get("message");
  const starredOnly = searchParams.get("starred") === "1";
  const q = searchParams.get("q") ?? "";
  const rawFolder = searchParams.get("folder");
  const folderKindParam: SystemFolderKind | null =
    !folderIdParam &&
    !labelIdParam &&
    !starredOnly &&
    (rawFolder === null || (SYSTEM_FOLDER_KINDS as readonly string[]).includes(rawFolder))
      ? ((rawFolder ?? "inbox") as SystemFolderKind)
      : null;

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeSeed, setComposeSeed] = useState<ComposeSeed | null>(null);

  const base = `/api/mailboxes/${mailbox.id}`;

  const foldersQuery = useQuery({
    queryKey: ["folders", mailbox.id],
    queryFn: () => apiFetch<{ folders: FolderRow[] }>(`${base}/folders`),
  });

  const labelsQuery = useQuery({
    queryKey: ["labels", mailbox.id],
    queryFn: () => apiFetch<{ labels: LabelRow[] }>(`${base}/labels`),
  });

  const listMode = q ? "search" : folderKindParam === "drafts" && !folderIdParam ? "drafts" : "messages";

  const messagesQuery = useInfiniteQuery({
    queryKey: [
      "messages",
      mailbox.id,
      folderKindParam,
      folderIdParam,
      labelIdParam,
      starredOnly,
      listMode,
    ],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "25" });
      if (folderKindParam) params.set("folderKind", folderKindParam);
      if (folderIdParam) params.set("folderId", folderIdParam);
      if (labelIdParam) params.set("labelId", labelIdParam);
      if (starredOnly) params.set("starredOnly", "true");
      if (pageParam) params.set("cursor", pageParam);
      return apiFetch<{ items: MessageSummary[]; nextCursor: string | null; total: number }>(
        `${base}/messages?${params.toString()}`,
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    enabled: listMode === "messages",
  });

  const searchQuery = useQuery({
    queryKey: ["search", mailbox.id, q],
    queryFn: () =>
      apiFetch<{ items: MessageSummary[] }>(
        `${base}/search?q=${encodeURIComponent(q)}&limit=50`,
      ),
    enabled: listMode === "search",
  });

  const draftsQuery = useQuery({
    queryKey: ["drafts", mailbox.id],
    queryFn: () => apiFetch<{ drafts: DraftRow[] }>(`${base}/drafts`),
  });

  const detailQuery = useQuery({
    queryKey: ["message", mailbox.id, messageId],
    queryFn: () => apiFetch<{ message: MessageDetail }>(`${base}/messages/${messageId}`),
    enabled: Boolean(messageId),
  });

  const folders = foldersQuery.data?.folders ?? [];
  const labels = labelsQuery.data?.labels ?? [];
  const messages = useMemo(
    () =>
      listMode === "search"
        ? (searchQuery.data?.items ?? [])
        : (messagesQuery.data?.pages.flatMap((page) => page.items) ?? []),
    [listMode, searchQuery.data, messagesQuery.data],
  );

  const activeFolder = folders.find((folder) =>
    folderIdParam ? folder.id === folderIdParam : folder.kind === folderKindParam,
  );
  const activeLabel = labels.find((label) => label.id === labelIdParam);
  const title = q
    ? `Search: ${q}`
    : starredOnly
      ? "Starred"
      : activeLabel?.name ?? activeFolder?.name ?? TITLES[folderKindParam ?? "inbox"] ?? "Mail";
  const detail = detailQuery.data?.message ?? null;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["messages", mailbox.id] });
    void queryClient.invalidateQueries({ queryKey: ["search", mailbox.id] });
    void queryClient.invalidateQueries({ queryKey: ["folders", mailbox.id] });
    void queryClient.invalidateQueries({ queryKey: ["labels", mailbox.id] });
    void queryClient.invalidateQueries({ queryKey: ["drafts", mailbox.id] });
    void queryClient.invalidateQueries({ queryKey: ["message", mailbox.id] });
  };

  function go(next: Record<string, string | null>): void {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(next)) {
      if (value === null || value === "") params.delete(key);
      else params.set(key, value);
    }
    const queryString = params.toString();
    router.push(`/mail/${mailbox.id}${queryString ? `?${queryString}` : ""}`);
    setSidebarOpen(false);
  }

  function selectFolder(folder: FolderRow): void {
    if (folder.kind === "custom") {
      go({ folder: null, folderId: folder.id, label: null, starred: null, message: null, q: null });
    } else {
      go({ folder: folder.kind, folderId: null, label: null, starred: null, message: null, q: null });
    }
  }

  async function patchMessage(id: string, patch: Record<string, unknown>): Promise<void> {
    try {
      await apiFetch(`${base}/messages/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the message.");
    }
  }

  async function moveTo(id: string, kind: SystemFolderKind): Promise<void> {
    const folder = folders.find((entry) => entry.kind === kind);
    if (!folder) {
      toast.error(`This mailbox has no ${kind} folder.`);
      return;
    }
    await patchMessage(id, { folderId: folder.id });
    toast.success(`Moved to ${TITLES[kind] ?? kind}`);
  }

  async function deleteMessage(id: string, permanent: boolean): Promise<void> {
    if (permanent && !window.confirm("Delete this message permanently? This cannot be undone.")) return;
    try {
      await apiFetch(`${base}/messages/${id}`, { method: "DELETE" });
      toast.success(permanent ? "Message deleted" : "Moved to Trash");
      refresh();
      go({ message: null });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the message.");
    }
  }

  async function reportSpam(id: string): Promise<void> {
    try {
      await apiFetch(`${base}/spam-reports`, {
        method: "POST",
        body: JSON.stringify({ messageId: id, reason: "spam" }),
      });
      toast.success("Reported as spam");
      refresh();
      go({ message: null });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not report the message.");
    }
  }

  function openCompose(seed: ComposeSeed | null): void {
    setComposeSeed(seed);
    setComposeOpen(true);
  }

  async function createFolder(): Promise<void> {
    const name = window.prompt("New folder name");
    if (!name?.trim()) return;
    try {
      await apiFetch(`${base}/folders`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim() }),
      });
      toast.success("Folder created");
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the folder.");
    }
  }

  async function deleteDraft(draftId: string): Promise<void> {
    if (!window.confirm("Delete this draft?")) return;
    try {
      await apiFetch(`${base}/drafts/${draftId}`, { method: "DELETE" });
      toast.success("Draft deleted");
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the draft.");
    }
  }

  function reply(detail: MessageDetail): void {
    const references = [
      ...(detail.referencesHeader?.match(/<[^<>]+>/g) ?? []),
      ...(detail.messageIdHeader ? [detail.messageIdHeader] : []),
    ];
    openCompose({
      to: [detail.replyTo ?? detail.from],
      subject: /^re:/i.test(detail.subject) ? detail.subject : `Re: ${detail.subject}`,
      inReplyTo: detail.messageIdHeader,
      references,
      replyToMessageId: detail.id,
    });
  }

  function onSearchSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    go({ q: value || null, message: null });
  }

  const unread = messages.filter((message) => !message.isRead).length;
  const draftCount = draftsQuery.data?.drafts.length ?? 0;

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      {sidebarOpen ? (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r bg-card transition-transform md:static md:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex items-center justify-between px-4 pb-2 pt-4">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="flex min-w-0 items-center gap-2 text-left">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                  <Mail className="h-4 w-4" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{mailbox.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {mailbox.addresses[0]?.address ?? user.email}
                  </span>
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel>Mailboxes</DropdownMenuLabel>
              {mailboxes.map((entry) => (
                <DropdownMenuItem
                  key={entry.id}
                  onSelect={() => router.push(`/mail/${entry.id}`)}
                  className={entry.id === mailbox.id ? "bg-accent" : undefined}
                >
                  <span className="truncate">{entry.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{entry.role}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => router.push("/mail")}>All mailboxes</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            className="rounded-md p-1 text-muted-foreground md:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-3 pb-2">
          <Button className="w-full justify-start" onClick={() => openCompose(null)}>
            <PenSquare className="h-4 w-4" />
            Compose
          </Button>
        </div>

        <nav className="scrollbar-thin flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {folders.map((folder) => {
            const Icon = FOLDER_ICONS[folder.kind] ?? Tag;
            const selected =
              folderIdParam === folder.id ||
              (!folderIdParam && !activeLabel && !starredOnly && folderKindParam === folder.kind);
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => selectFolder(folder)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent",
                  selected && "bg-accent font-medium",
                )}
              >
                <Icon className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">{folder.name}</span>
                {folder.kind === "drafts" && draftCount > 0 ? (
                  <span className="ml-auto text-xs text-muted-foreground">{draftCount}</span>
                ) : folder.unread > 0 ? (
                  <span className="ml-auto rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">
                    {folder.unread}
                  </span>
                ) : null}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => go({ folder: "inbox", starred: "1", label: null, folderId: null, message: null, q: null })}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent",
              starredOnly && "bg-accent font-medium",
            )}
          >
            <Star className="h-4 w-4 text-muted-foreground" />
            Starred
          </button>

          <button
            type="button"
            onClick={() => void createFolder()}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Plus className="h-4 w-4" />
            New folder
          </button>

          {labels.length > 0 ? (
            <div className="pt-3">
              <p className="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Labels
              </p>
              {labels.map((label) => (
                <button
                  key={label.id}
                  type="button"
                  onClick={() =>
                    go({ label: label.id, folder: null, folderId: null, starred: null, message: null, q: null })
                  }
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent",
                    labelIdParam === label.id && "bg-accent font-medium",
                  )}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: label.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="truncate">{label.name}</span>
                  {label.count > 0 ? (
                    <span className="ml-auto text-xs text-muted-foreground">{label.count}</span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}
        </nav>

        <div className="space-y-1 border-t px-3 py-3">
          {user.role === "admin" ? (
            <Link
              href="/admin"
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <ShieldCheck className="h-4 w-4" />
              Administration
            </Link>
          ) : null}
          <Link
            href={`/mail/${mailbox.id}/settings`}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Settings className="h-4 w-4" />
            Settings
          </Link>
          <SignOutButton compact />
          <p className="truncate px-2 pt-1 text-xs text-muted-foreground">{user.email}</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-card px-3">
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </Button>

          <form onSubmit={onSearchSubmit} className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              key={q}
              name="q"
              defaultValue={q}
              placeholder="Search this mailbox"
              className="pl-9"
              aria-label="Search mail"
            />
          </form>

          <Button
            variant="ghost"
            size="icon"
            aria-label="Refresh"
            onClick={() => refresh()}
            disabled={foldersQuery.isFetching || messagesQuery.isFetching}
          >
            <RefreshCw className={cn("h-4 w-4", messagesQuery.isFetching && "animate-spin")} />
          </Button>

          <Button size="sm" onClick={() => openCompose(null)} className="hidden sm:inline-flex">
            <PenSquare className="h-4 w-4" />
            Compose
          </Button>
        </header>

        <div className="flex min-h-0 flex-1">
          <section
            className={cn(
              "scrollbar-thin w-full shrink-0 overflow-y-auto border-r md:w-[370px]",
              messageId ? "hidden md:block" : "block",
            )}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-card/95 px-4 py-2 backdrop-blur">
              <div className="flex items-baseline gap-2">
                <h1 className="text-sm font-semibold">{title}</h1>
                <span className="text-xs text-muted-foreground">
                  {listMode === "drafts"
                    ? `${draftsQuery.data?.drafts.length ?? 0} drafts`
                    : `${unread} unread`}
                </span>
              </div>
              {q ? (
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:underline"
                  onClick={() => go({ q: null })}
                >
                  Clear search
                </button>
              ) : null}
            </div>

            {listMode === "drafts" ? (
              <DraftList
                drafts={draftsQuery.data?.drafts ?? []}
                loading={draftsQuery.isLoading}
                onOpen={(draft) =>
                  openCompose({
                    draftId: draft.id,
                    to: draft.to,
                    cc: draft.cc,
                    bcc: draft.bcc,
                    subject: draft.subject,
                    text: draft.text ?? "",
                    inReplyTo: draft.inReplyTo,
                    fromAddressId: draft.fromAddressId,
                  })
                }
                onDelete={(draft) => void deleteDraft(draft.id)}
              />
            ) : messagesQuery.isError || searchQuery.isError ? (
              <EmptyState
                title="Could not load messages"
                detail="Check your connection and try again."
                action={<Button onClick={() => refresh()}>Retry</Button>}
              />
            ) : (messagesQuery.isLoading && listMode === "messages") || (searchQuery.isLoading && listMode === "search") ? (
              <div className="flex items-center justify-center py-16 text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : messages.length === 0 ? (
              <EmptyState
                title={q ? "No matches" : "Nothing here yet"}
                detail={q ? "Try a different search term." : "Messages delivered to this mailbox will appear here."}
              />
            ) : (
              <ul>
                {messages.map((message) => (
                  <MessageRow
                    key={message.id}
                    message={message}
                    selected={message.id === messageId}
                    onSelect={() => {
                      if (!message.isRead) void patchMessage(message.id, { isRead: true });
                      go({ message: message.id });
                    }}
                    onToggleStar={() => void patchMessage(message.id, { isStarred: !message.isStarred })}
                  />
                ))}
              </ul>
            )}

            {listMode === "messages" && messagesQuery.hasNextPage ? (
              <div className="p-3">
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => void messagesQuery.fetchNextPage()}
                  disabled={messagesQuery.isFetchingNextPage}
                >
                  {messagesQuery.isFetchingNextPage ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Load more
                </Button>
              </div>
            ) : null}
          </section>

          <section
            className={cn(
              "scrollbar-thin min-w-0 flex-1 overflow-y-auto",
              messageId ? "block" : "hidden md:block",
            )}
          >
            {messageId ? (
              detailQuery.isLoading ? (
                <div className="flex items-center justify-center py-24 text-muted-foreground">
                  <Loader2 className="h-6 w-6 animate-spin" />
                </div>
              ) : detailQuery.isError || !detail ? (
                <EmptyState
                  title="Message not available"
                  detail="It may have been deleted or moved."
                  action={<Button onClick={() => go({ message: null })}>Back to list</Button>}
                />
              ) : (
                <article className="mx-auto max-w-4xl p-4 md:p-6">
                  <div className="mb-4 flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="md:hidden"
                      onClick={() => go({ message: null })}
                      aria-label="Back to list"
                    >
                      <ArrowLeft className="h-4 w-4" />
                    </Button>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => reply(detail)}>
                        <Reply className="h-4 w-4" />
                        Reply
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void patchMessage(detail.id, { isStarred: !detail.isStarred })}
                      >
                        <Star className={cn("h-4 w-4", detail.isStarred && "fill-amber-400 text-amber-500")} />
                        {detail.isStarred ? "Starred" : "Star"}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="sm" variant="outline">
                            <Tag className="h-4 w-4" />
                            Labels
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          {labels.length === 0 ? (
                            <DropdownMenuItem disabled>No labels yet</DropdownMenuItem>
                          ) : (
                            labels.map((label) => {
                              const active = detail.labels.some((entry) => entry.id === label.id);
                              return (
                                <DropdownMenuItem
                                  key={label.id}
                                  onSelect={() =>
                                    void patchMessage(
                                      detail.id,
                                      active ? { removeLabelIds: [label.id] } : { addLabelIds: [label.id] },
                                    )
                                  }
                                >
                                  <span
                                    className="h-2.5 w-2.5 rounded-full"
                                    style={{ backgroundColor: label.color ?? "var(--muted-foreground)" }}
                                  />
                                  <span className="flex-1 truncate">{label.name}</span>
                                  {active ? <span className="text-xs">✓</span> : null}
                                </DropdownMenuItem>
                              );
                            })
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void patchMessage(detail.id, { isRead: !detail.isRead })}
                      >
                        {detail.isRead ? <Mail className="h-4 w-4" /> : <MailOpen className="h-4 w-4" />}
                        {detail.isRead ? "Mark unread" : "Mark read"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => void moveTo(detail.id, "archive")}>
                        <Archive className="h-4 w-4" />
                        Archive
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void deleteMessage(detail.id, detail.folderKind === "trash")}
                      >
                        <Trash2 className="h-4 w-4" />
                        {detail.folderKind === "trash" ? "Delete forever" : "Trash"}
                      </Button>
                      <Button size="sm" variant="outline" asChild>
                        <a href={`${base}/messages/${detail.id}/raw`}>
                          <Download className="h-4 w-4" />
                          .eml
                        </a>
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => void reportSpam(detail.id)}>
                        <ShieldAlert className="h-4 w-4" />
                        Spam
                      </Button>
                    </div>
                  </div>

                  <header className="mb-4 space-y-3 rounded-xl border bg-card p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="text-lg font-semibold leading-tight">
                          {detail.subject || "(no subject)"}
                        </h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                          <span className="font-medium text-foreground">
                            {detail.from.name || detail.from.email}
                          </span>{" "}
                          &lt;{detail.from.email}&gt;
                        </p>
                        <p className="text-xs text-muted-foreground">
                          To {detail.to.map((entry) => entry.email).join(", ") || "—"}
                          {detail.cc.length > 0
                            ? ` · Cc ${detail.cc.map((entry) => entry.email).join(", ")}`
                            : ""}
                        </p>
                      </div>
                      <time className="text-xs text-muted-foreground" dateTime={detail.receivedAt}>
                        {formatDate(detail.receivedAt)}
                      </time>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {detail.authentication.trusted &&
                      (detail.authentication.spf === "pass" || detail.authentication.dkim === "pass") ? (
                        <Badge variant="secondary" className="gap-1">
                          <ShieldCheck className="h-3 w-3" />
                          Verified sender
                        </Badge>
                      ) : detail.authentication.available ? (
                        <Badge variant="outline" className="gap-1">
                          <ShieldAlert className="h-3 w-3" />
                          Authentication unverified
                        </Badge>
                      ) : null}
                      {detail.spam.status !== "clean" ? (
                        <Badge variant="destructive">{detail.spam.status}</Badge>
                      ) : null}
                      {detail.labels.map((label) => (
                        <span
                          key={label.id}
                          className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: label.color ?? "var(--muted-foreground)" }}
                          />
                          {label.name}
                        </span>
                      ))}
                    </div>
                  </header>

                  <MessageBody detail={detail} />

                  {detail.attachments.length > 0 ? (
                    <div className="mt-4 rounded-xl border bg-card p-4">
                      <h3 className="mb-2 flex items-center gap-2 text-sm font-medium">
                        <Paperclip className="h-4 w-4" />
                        {detail.attachments.length} attachment
                        {detail.attachments.length === 1 ? "" : "s"}
                      </h3>
                      <ul className="space-y-2">
                        {detail.attachments.map((attachment) => (
                          <li key={attachment.id}>
                            <a
                              href={`${base}/messages/${detail.id}/attachments/${attachment.id}`}
                              className="flex items-center justify-between rounded-md border px-3 py-2 text-sm hover:bg-accent"
                            >
                              <span className="truncate">{attachment.filename}</span>
                              <span className="ml-3 shrink-0 text-xs text-muted-foreground">
                                {formatBytes(attachment.sizeBytes)}
                              </span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </article>
              )
            ) : (
              <div className="hidden h-full items-center justify-center p-8 text-center md:flex">
                <div>
                  <MailOpen className="mx-auto h-10 w-10 text-muted-foreground/60" />
                  <p className="mt-3 text-sm font-medium">Select a message</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {title} is ready. Choose a message to read it here.
                  </p>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      <ComposeDialog
        open={composeOpen}
        onOpenChange={setComposeOpen}
        mailbox={mailbox}
        seed={composeSeed}
        onSent={() => {
          refresh();
          go({ folder: "sent", folderId: null, label: null, starred: null, message: null, q: null });
        }}
        onDraftSaved={() => refresh()}
      />
    </div>
  );
}

function MessageRow({
  message,
  selected,
  onSelect,
  onToggleStar,
}: {
  message: MessageSummary;
  selected: boolean;
  onSelect: () => void;
  onToggleStar: () => void;
}) {
  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        onClick={onSelect}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect();
          }
        }}
        className={cn(
          "flex cursor-pointer gap-3 border-b px-4 py-3 transition-colors hover:bg-accent/60",
          selected && "bg-accent",
          !message.isRead && "bg-card",
        )}
      >
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground">
          {initials(message.from.name || message.from.email)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cn("truncate text-sm", !message.isRead ? "font-semibold" : "text-foreground/80")}>
              {message.from.name || message.from.email}
            </span>
            {!message.isRead ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /> : null}
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {formatShortDate(message.receivedAt)}
            </span>
          </div>
          <p className={cn("mt-0.5 truncate text-sm", !message.isRead && "font-medium")}>
            {message.subject || "(no subject)"}
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{message.snippet || "No preview"}</p>
          <div className="mt-1 flex items-center gap-2">
            {message.hasAttachments ? <Paperclip className="h-3 w-3 text-muted-foreground" /> : null}
            {message.labels.slice(0, 3).map((label) => (
              <span key={label.id} className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: label.color ?? "var(--muted-foreground)" }}
                />
                {label.name}
              </span>
            ))}
          </div>
        </div>
        <button
          type="button"
          aria-label={message.isStarred ? "Unstar message" : "Star message"}
          className="mt-0.5 h-6 w-6 shrink-0 rounded-md text-muted-foreground hover:bg-background"
          onClick={(event) => {
            event.stopPropagation();
            onToggleStar();
          }}
        >
          <Star className={cn("h-4 w-4", message.isStarred && "fill-amber-400 text-amber-500")} />
        </button>
      </div>
    </li>
  );
}

function DraftList({
  drafts,
  loading,
  onOpen,
  onDelete,
}: {
  drafts: DraftRow[];
  loading: boolean;
  onOpen: (draft: DraftRow) => void;
  onDelete: (draft: DraftRow) => void;
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }
  if (drafts.length === 0) {
    return <EmptyState title="No drafts" detail="Drafts you save from the composer will appear here." />;
  }
  return (
    <ul>
      {drafts.map((draft) => (
        <li key={draft.id} className="flex items-center border-b">
          <button
            type="button"
            onClick={() => onOpen(draft)}
            className="flex min-w-0 flex-1 flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-accent/60"
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <FileText className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="truncate">{draft.subject || "(no subject)"}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {formatShortDate(draft.updatedAt)}
              </span>
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {draft.to.map((entry) => entry.email).join(", ") || "No recipients"}
            </span>
          </button>
          <button
            type="button"
            aria-label="Delete draft"
            className="mr-2 rounded-md p-2 text-muted-foreground hover:bg-accent"
            onClick={() => onDelete(draft)}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function EmptyState({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <MailOpen className="h-9 w-9 text-muted-foreground/50" />
      <p className="mt-3 text-sm font-medium">{title}</p>
      <p className="mt-1 max-w-xs text-sm text-muted-foreground">{detail}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
