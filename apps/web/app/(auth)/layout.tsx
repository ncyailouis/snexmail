import Link from "next/link";
import { MailCheck } from "lucide-react";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-8 bg-gradient-to-b from-secondary/60 to-background px-4 py-10">
      <Link href="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <MailCheck className="h-5 w-5" />
        </span>
        SNexMail
      </Link>
      <main className="w-full max-w-md">{children}</main>
      <p className="text-xs text-muted-foreground">
        Private webmail for your own domain. No advertising, no tracking pixels.
      </p>
    </div>
  );
}
