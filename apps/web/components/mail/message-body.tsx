"use client";

import { buildMessageDocument, sanitizeHtml, type MessageDetail } from "@mail/shared";
import { ImageOff } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * Message body rendering.
 *
 * The HTML is sanitised twice by design: once here so we can count blocked
 * remote images, then again inside `buildMessageDocument`. The document is
 * rendered in a fully sandboxed iframe (no scripts, no same-origin) whose CSP
 * forbids network access unless the user opts into remote images.
 */
export function MessageBody({ detail }: { detail: MessageDetail }) {
  const [showImages, setShowImages] = useState(false);

  const sanitized = useMemo(
    () => sanitizeHtml(detail.bodyHtml ?? "", { allowRemoteImages: showImages }),
    [detail.bodyHtml, showImages],
  );

  const document = useMemo(
    () =>
      detail.bodyHtml
        ? buildMessageDocument({ html: sanitized.html, allowRemoteImages: showImages })
        : "",
    [detail.bodyHtml, sanitized.html, showImages],
  );

  if (!detail.bodyHtml) {
    return (
      <div className="rounded-lg border bg-card p-4">
        <pre className="message-text">{detail.bodyText ?? "This message has no content."}</pre>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {sanitized.blockedImages.length > 0 && !showImages ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
          <ImageOff className="h-4 w-4 text-muted-foreground" />
          <span>
            {sanitized.blockedImages.length} remote image
            {sanitized.blockedImages.length === 1 ? "" : "s"} blocked to protect your privacy.
          </span>
          <Button size="sm" variant="outline" onClick={() => setShowImages(true)}>
            Load images
          </Button>
        </div>
      ) : null}

      {sanitized.truncated ? (
        <p className="text-xs text-muted-foreground">
          This message was very large and has been truncated for display. Download the original for the full content.
        </p>
      ) : null}

      <iframe
        title="Message content"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={document}
        className="h-[62vh] w-full rounded-lg border bg-white"
      />
    </div>
  );
}
