import type { InboundRepository, InboundWrite, ResolvedMailbox } from "../src/inbound/repository";
import type { InboundMessageLike } from "../src/inbound/store";

/** Small, focused test doubles for the inbound pipeline. */

export interface RawMessageOptions {
  from?: string;
  to?: string;
  subject?: string;
  messageId?: string;
  body?: string;
  html?: string;
  authenticationResults?: string;
  extraHeaders?: string[];
  attachments?: Array<{
    filename: string;
    contentType?: string;
    contentId?: string;
    inline?: boolean;
    base64: string;
  }>;
}

export function buildRawMessage(options: RawMessageOptions = {}): Uint8Array {
  const from = options.from ?? "Sender Name <sender@example.com>";
  const to = options.to ?? "box@example.com";
  const subject = options.subject ?? "Hello";
  const messageId = options.messageId ?? "<msg-1@example.com>";
  const body = options.body ?? "Plain body";

  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: ${messageId}`,
    "Date: Thu, 03 Dec 2026 10:00:00 +0000",
    "MIME-Version: 1.0",
  ];
  if (options.authenticationResults) {
    headers.push(`Authentication-Results: ${options.authenticationResults}`);
  }
  headers.push(...(options.extraHeaders ?? []));

  const attachments = options.attachments ?? [];
  if (attachments.length === 0 && !options.html) {
    headers.push('Content-Type: text/plain; charset="utf-8"');
    return new TextEncoder().encode(`${headers.join("\r\n")}\r\n\r\n${body}`);
  }

  const boundary = "test-boundary-42";
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);

  const parts: string[] = [];
  if (options.html !== undefined) {
    parts.push(
      [
        `--${boundary}`,
        'Content-Type: text/html; charset="utf-8"',
        "",
        options.html,
      ].join("\r\n"),
    );
  }
  parts.push(
    [`--${boundary}`, 'Content-Type: text/plain; charset="utf-8"', "", body].join("\r\n"),
  );

  for (const attachment of attachments) {
    const disposition = attachment.inline ? "inline" : "attachment";
    parts.push(
      [
        `--${boundary}`,
        `Content-Type: ${attachment.contentType ?? "application/octet-stream"}`,
        `Content-Disposition: ${disposition}; filename="${attachment.filename}"`,
        "Content-Transfer-Encoding: base64",
        attachment.contentId ? `Content-ID: <${attachment.contentId}>` : "",
        "",
        attachment.base64,
      ]
        .filter((line, index, all) => !(line === "" && all[index - 1] === ""))
        .join("\r\n"),
    );
  }

  return new TextEncoder().encode(
    `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n--${boundary}--\r\n`,
  );
}

export function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export interface TestMessage extends InboundMessageLike {
  rejected: string | null;
}

export function makeMessage(bytes: Uint8Array, overrides: Partial<InboundMessageLike> = {}): TestMessage {
  const message: TestMessage = {
    from: "sender@example.com",
    to: "box@example.com",
    raw: streamOf(bytes),
    rejected: null,
    setReject(reason: string) {
      message.rejected = reason;
    },
    ...overrides,
  };
  return message;
}

export class FakeBucket {
  readonly objects = new Map<string, Uint8Array>();
  readonly deletes: string[] = [];
  failKeyPrefix: string | null = null;

  async put(key: string, value: Uint8Array): Promise<R2Object> {
    if (this.failKeyPrefix && key.startsWith(this.failKeyPrefix)) {
      throw new Error(`R2 put failed for ${key}`);
    }
    this.objects.set(key, value);
    return {} as R2Object;
  }

  async delete(key: string): Promise<void> {
    this.deletes.push(key);
    this.objects.delete(key);
  }
}

export interface FakeRepositoryState {
  mailbox: ResolvedMailbox | null;
  folders: { inbox: string; spam: string };
  policy: { blockedBy: string | null; allowedBy: string | null };
  priorMessages: number;
  existingMessageId: string | null;
  writes: InboundWrite[];
  failWrite: Error | null;
}

export function createFakeRepository(overrides: Partial<FakeRepositoryState> = {}): {
  repository: InboundRepository;
  state: FakeRepositoryState;
} {
  const state: FakeRepositoryState = {
    mailbox: {
      mailboxId: "11111111-1111-4111-8111-111111111111",
      mailboxName: "Test Mailbox",
      addressId: "22222222-2222-4222-8222-222222222222",
      address: "box@example.com",
      isPrimary: true,
    },
    folders: { inbox: "folder-inbox", spam: "folder-spam" },
    policy: { blockedBy: null, allowedBy: null },
    priorMessages: 3,
    existingMessageId: null,
    writes: [],
    failWrite: null,
    ...overrides,
  };

  const repository: InboundRepository = {
    resolveMailbox: async () => state.mailbox,
    resolveDeliveryFolder: async (_mailboxId, kind) =>
      kind === "inbox" ? state.folders.inbox : state.folders.spam,
    loadSenderPolicy: async () => state.policy,
    countPriorMessages: async () => state.priorMessages,
    findExistingMessage: async () => state.existingMessageId,
    createMessage: async (write) => {
      if (state.failWrite) throw state.failWrite;
      state.writes.push(write);
    },
  };

  return { repository, state };
}
