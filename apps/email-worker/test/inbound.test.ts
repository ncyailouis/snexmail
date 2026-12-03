import { describe, expect, it } from "vitest";
import { silentLogger } from "../src/logger";
import { processInboundMessage } from "../src/inbound/store";
import { readStreamWithLimit, extractHeaderBlockText, firstHeaderValue } from "../src/inbound/headers";
import { recipientCandidates, stripPlusTag } from "../src/inbound/recipients";
import { buildSnippet, deriveThreadId, selectAttachments, truncateUtf8 } from "../src/inbound/compose";
import { buildRawMessage, createFakeRepository, FakeBucket, makeMessage, streamOf } from "./helpers";

const logger = silentLogger;

function deps(repository = createFakeRepository().repository, bucket = new FakeBucket()) {
  return {
    deps: { repository, bucket: bucket as unknown as R2Bucket, logger },
    bucket,
  };
}

describe("recipient resolution", () => {
  it("strips a plus tag without touching the domain", () => {
    expect(stripPlusTag("user+News@example.com")).toBe("user@example.com");
    expect(stripPlusTag("user+tag@mail.example.com")).toBe("user@mail.example.com");
    expect(stripPlusTag("user@example.com")).toBe("user@example.com");
  });

  it("prefers the exact address and falls back to the base address", () => {
    expect(recipientCandidates("User+Tag@Example.com")).toEqual([
      "user+tag@example.com",
      "user@example.com",
    ]);
    expect(recipientCandidates("Box <Box@Example.com>")).toEqual(["box@example.com"]);
    expect(recipientCandidates("   ")).toEqual([]);
  });
});

describe("raw reading", () => {
  it("reads a stream under the limit", async () => {
    const result = await readStreamWithLimit(streamOf(new Uint8Array([1, 2, 3])), 10);
    expect(result.tooLarge).toBe(false);
    expect([...result.bytes]).toEqual([1, 2, 3]);
  });

  it("cancels and reports a message over the limit", async () => {
    const result = await readStreamWithLimit(streamOf(new Uint8Array(11)), 10);
    expect(result.tooLarge).toBe(true);
    expect(result.bytes.byteLength).toBe(0);
  });

  it("reads only the first field of a repeated header", () => {
    const raw = [
      "Authentication-Results: mx.cloudflare.net; spf=pass",
      "Authentication-Results: evil.example; spf=fail",
      "",
      "body",
    ].join("\r\n");
    const block = extractHeaderBlockText(new TextEncoder().encode(raw));
    expect(firstHeaderValue(block, "Authentication-Results")).toBe(
      "mx.cloudflare.net; spf=pass",
    );
  });
});

describe("body helpers", () => {
  it("truncates on a UTF-8 boundary without splitting a code point", () => {
    const value = "aé€𝄞".repeat(50);
    const result = truncateUtf8(value, 10);
    expect(result.truncated).toBe(true);
    expect(new TextEncoder().encode(result.value).byteLength).toBeLessThanOrEqual(10);
    expect(result.value).not.toContain("\uFFFD");
  });

  it("builds a single-line snippet from html when there is no text part", () => {
    const snippet = buildSnippet("", "<p>Hello &amp; welcome</p><p>Second line</p>");
    expect(snippet).toBe("Hello & welcome Second line");
  });

  it("threads on the first References id", () => {
    expect(
      deriveThreadId({ messageId: "b", inReplyTo: "b", references: "<a@x> <b@x>" }),
    ).toBe("a@x");
    expect(deriveThreadId({ messageId: "c", inReplyTo: "b", references: null })).toBe("b");
  });
});

describe("attachment budget", () => {
  const candidate = (bytes: number, name = "f.bin") => ({
    filename: name,
    contentType: "application/octet-stream",
    contentId: null,
    isInline: false,
    bytes: new Uint8Array(bytes),
  });

  it("skips empty parts", () => {
    const result = selectAttachments([candidate(0)]);
    expect(result.accepted).toHaveLength(0);
    expect(result.skipped).toEqual([{ filename: "f.bin", reason: "empty" }]);
  });

  it("skips parts over the per-file limit", () => {
    const result = selectAttachments([candidate(15 * 1024 * 1024 + 1)]);
    expect(result.accepted).toHaveLength(0);
    expect(result.skipped[0]?.reason).toBe("too-large");
  });

  it("enforces the count limit", () => {
    const result = selectAttachments(Array.from({ length: 21 }, (_, i) => candidate(1, `${i}.bin`)));
    expect(result.accepted).toHaveLength(20);
    expect(result.skipped).toEqual([{ filename: "20.bin", reason: "count-limit" }]);
  });
});

describe("inbound pipeline", () => {
  it("rejects a recipient that is not configured", async () => {
    const { repository } = createFakeRepository({ mailbox: null });
    const { deps: dependencies, bucket } = deps(repository);

    const result = await processInboundMessage(
      dependencies,
      makeMessage(buildRawMessage()),
    );

    expect(result).toEqual({ status: "rejected", reason: "recipient address is not configured" });
    expect(bucket.objects.size).toBe(0);
  });

  it("stores a clean message in the inbox with raw MIME in R2", async () => {
    const { repository, state } = createFakeRepository();
    const { deps: dependencies, bucket } = deps(repository);

    const result = await processInboundMessage(
      dependencies,
      makeMessage(buildRawMessage({ body: "Hello there" })),
      { now: new Date("2026-12-03T10:00:00Z") },
    );

    expect(result.status).toBe("stored");
    if (result.status !== "stored") return;

    expect(result.folderKind).toBe("inbox");
    expect(state.writes).toHaveLength(1);
    const write = state.writes[0];
    expect(write?.message.folderId).toBe("folder-inbox");
    expect(write?.message.fromEmail).toBe("sender@example.com");
    expect(write?.message.bodyText?.trim()).toBe("Hello there");
    expect(write?.message.receivedAt).toEqual(new Date("2026-12-03T10:00:00Z"));
    expect(write?.recipients.some((row) => row.kind === "to" && row.email === "box@example.com")).toBe(true);

    const rawKey = write?.message.rawR2Key ?? "";
    expect(rawKey.startsWith("raw/")).toBe(true);
    expect(bucket.objects.has(rawKey)).toBe(true);
  });

  it("routes a blocked sender to spam with a 100 score", async () => {
    const { repository, state } = createFakeRepository({
      policy: { blockedBy: "example.com", allowedBy: null },
    });
    const { deps: dependencies } = deps(repository);

    const result = await processInboundMessage(dependencies, makeMessage(buildRawMessage()));

    expect(result.status).toBe("stored");
    if (result.status !== "stored") return;
    expect(result.folderKind).toBe("spam");
    expect(result.spamStatus).toBe("blocked");
    expect(result.spamScore).toBe(100);
    expect(state.writes[0]?.message.folderId).toBe("folder-spam");
  });

  it("honours the allowlist even when authentication fails", async () => {
    const { repository, state } = createFakeRepository({
      policy: { blockedBy: null, allowedBy: "sender@example.com" },
    });
    const { deps: dependencies } = deps(repository);

    const result = await processInboundMessage(
      dependencies,
      makeMessage(
        buildRawMessage({
          authenticationResults: "mx.cloudflare.net; spf=fail; dkim=fail; dmarc=fail",
        }),
      ),
    );

    expect(result.status).toBe("stored");
    if (result.status !== "stored") return;
    expect(result.spamStatus).toBe("allowed");
    expect(result.folderKind).toBe("inbox");
    expect(state.writes[0]?.message.folderId).toBe("folder-inbox");
  });

  it("marks a failing, unauthenticated message as spam", async () => {
    const { repository, state } = createFakeRepository({ priorMessages: 0 });
    const { deps: dependencies } = deps(repository);

    const result = await processInboundMessage(
      dependencies,
      makeMessage(
        buildRawMessage({
          authenticationResults: "mx.cloudflare.net; spf=fail; dkim=fail; dmarc=fail",
          subject: "URGENT!!! verify your account",
        }),
      ),
    );

    expect(result.status).toBe("stored");
    if (result.status !== "stored") return;
    expect(result.spamStatus).toBe("spam");
    expect(result.folderKind).toBe("spam");
    expect(state.writes[0]?.message.spamScore).toBeGreaterThanOrEqual(60);
  });

  it("does not trust Authentication-Results from another MX", async () => {
    const { repository, state } = createFakeRepository();
    const { deps: dependencies } = deps(repository);

    const result = await processInboundMessage(
      dependencies,
      makeMessage(
        buildRawMessage({
          authenticationResults: "evil.example; spf=pass; dkim=pass; dmarc=pass",
        }),
      ),
    );

    expect(result.status).toBe("stored");
    if (result.status !== "stored") return;
    expect(state.writes[0]?.message.authTrusted).toBe(false);
    expect(state.writes[0]?.message.authSpf).toBe("pass");
  });

  it("treats a repeated Message-ID as a duplicate and writes nothing", async () => {
    const { repository, state } = createFakeRepository({
      existingMessageId: "33333333-3333-4333-8333-333333333333",
    });
    const { deps: dependencies, bucket } = deps(repository);

    const result = await processInboundMessage(dependencies, makeMessage(buildRawMessage()));

    expect(result).toEqual({
      status: "duplicate",
      messageId: "33333333-3333-4333-8333-333333333333",
      mailboxId: "11111111-1111-4111-8111-111111111111",
    });
    expect(bucket.objects.size).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("stores inline attachments under the inline prefix", async () => {
    const { repository, state } = createFakeRepository();
    const { deps: dependencies, bucket } = deps(repository);

    const result = await processInboundMessage(
      dependencies,
      makeMessage(
        buildRawMessage({
          html: '<p>Logo <img src="cid:logo-1"></p>',
          attachments: [
            {
              filename: "logo.png",
              contentType: "image/png",
              contentId: "logo-1",
              inline: true,
              base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
            },
          ],
        }),
      ),
    );

    expect(result.status).toBe("stored");
    const attached = state.writes[0]?.attachments[0];
    expect(attached?.isInline).toBe(true);
    expect(attached?.r2Key.startsWith("inline/")).toBe(true);
    expect(attached?.filename).toBe("logo.png");
    expect(bucket.objects.has(attached?.r2Key ?? "")).toBe(true);
  });

  it("deletes the uploaded raw object when the database write fails", async () => {
    const { repository, state } = createFakeRepository({ failWrite: new Error("D1 unavailable") });
    const { deps: dependencies, bucket } = deps(repository);

    await expect(
      processInboundMessage(dependencies, makeMessage(buildRawMessage())),
    ).rejects.toThrow("D1 unavailable");

    expect(state.writes).toHaveLength(0);
    expect(bucket.objects.size).toBe(0);
    expect(bucket.deletes).toHaveLength(1);
    expect(bucket.deletes[0]?.startsWith("raw/")).toBe(true);
  });

  it("deletes the raw object when an attachment upload fails", async () => {
    const { repository, state } = createFakeRepository();
    const bucket = new FakeBucket();
    bucket.failKeyPrefix = "attachments/";
    const { deps: dependencies } = deps(repository, bucket);

    await expect(
      processInboundMessage(
        dependencies,
        makeMessage(
          buildRawMessage({
            attachments: [{ filename: "file.bin", base64: "AAECAw==" }],
          }),
        ),
      ),
    ).rejects.toThrow("R2 put failed");

    expect(state.writes).toHaveLength(0);
    expect(bucket.objects.size).toBe(0);
    expect(bucket.deletes.some((key) => key.startsWith("raw/"))).toBe(true);
  });
});
