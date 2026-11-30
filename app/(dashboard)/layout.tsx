import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AppShell } from "@/components/shell/app-shell";
import { prisma } from "@/lib/prisma";
import { currentAdmin } from "@/lib/api";
import { companyLogoUrl } from "@/lib/server/branding";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.companyId) redirect("/login");
  if (session.user.role === "GUARD") redirect("/m");
  if (session.user.role === "SUBCONTRACTOR") redirect("/portal");
  if (session.user.role === "CLIENT") redirect("/client");
  if (!(await currentAdmin(session))) redirect("/login?expired=1");

  const setting = await prisma.setting.findUnique({
    where: { companyId_key: { companyId: session.user.companyId, key: "company_name" } },
  });
  const companyName = setting?.value || process.env.COMPANY_NAME || "Vigilo";
  const collapsed = cookies().get("vigilo-sidebar")?.value === "collapsed";
  const logoUrl = await companyLogoUrl(session.user.companyId);

  return <AppShell companyName={companyName} logoUrl={logoUrl} initialCollapsed={collapsed}>{children}</AppShell>;
}
