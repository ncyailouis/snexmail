import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPanel } from "@/components/admin/admin-panel";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Administration" };
export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const session = await requireSession();
  if (session.user.role !== "admin") {
    redirect("/mail");
  }

  return <AdminPanel currentUserId={session.user.id} />;
}
