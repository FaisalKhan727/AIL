import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

export const metadata = { title: "Subcontractor portal" };

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");
  if (session.user.role !== "SUBCONTRACTOR") redirect(session.user.role === "GUARD" ? "/m" : session.user.role === "CLIENT" ? "/client" : "/dashboard");
  return <div className="min-h-screen bg-background">{children}</div>;
}
