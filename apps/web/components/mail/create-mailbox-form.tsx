"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/http-client";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function CreateMailboxForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const finalSlug = slugify(slug || name);
    if (name.trim().length === 0 || finalSlug.length < 2) {
      setError("Enter a name and a slug of at least two characters.");
      return;
    }
    setPending(true);
    try {
      const result = await apiFetch<{ mailboxId: string }>("/api/mailboxes", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), slug: finalSlug }),
      });
      toast.success("Mailbox created");
      router.push(`/mail/${result.mailboxId}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the mailbox.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="mailbox-name">Mailbox name</Label>
        <Input
          id="mailbox-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (!slug) setSlug(slugify(event.target.value));
          }}
          placeholder="Support"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="mailbox-slug">Address slug</Label>
        <div className="flex items-center gap-2">
          <Input
            id="mailbox-slug"
            value={slug}
            onChange={(event) => setSlug(slugify(event.target.value))}
            placeholder="support"
          />
          <span className="whitespace-nowrap text-sm text-muted-foreground">@your-domain</span>
        </div>
        <p className="text-xs text-muted-foreground">
          The primary address is created automatically from this slug.
        </p>
      </div>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        Create mailbox
      </Button>
    </form>
  );
}
