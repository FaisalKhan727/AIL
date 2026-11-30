import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { currentClient } from "@/lib/api";
import { ClientShell } from "@/components/client-portal/shell";

export const metadata = { title: "Client portal", robots: { index: false, follow: false } };

export default async function ClientPortalLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login?callbackUrl=/client");
  const role = session.user.role;
  if (role !== "CLIENT") redirect(role === "GUARD" ? "/m" : role === "SUBCONTRACTOR" ? "/portal" : "/dashboard");
  // Disabled, password reset or client made inactive: the session is over.
  if (!(await currentClient(session)).ok) redirect("/login?expired=1");
  return <ClientShell>{children}</ClientShell>;
}
