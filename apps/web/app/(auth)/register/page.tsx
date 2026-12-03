import { redirect } from "next/navigation";

/**
 * Public registration is disabled for this private deployment. Accounts are
 * provisioned by an administrator from /admin.
 */
export default function RegisterPage() {
  redirect("/login");
}
