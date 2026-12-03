import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AppShell } from "@/components/shell/app-shell";
import { prisma } from "@/lib/prisma";
import { currentAdmin } from "@/lib/api";
import { companyLogoUrl } from "@/lib/server/branding";
import { adminNeedsEnrolment } from "@/lib/server/mfa";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.companyId) redirect("/login");
  if (session.user.role === "GUARD") redirect("/m");
  if (session.user.role === "SUBCONTRACTOR") redirect("/portal");
  if (session.user.role === "CLIENT") redirect("/client");
  if (!(await currentAdmin(session))) redirect("/login?expired=1");
  // The company requires two-step sign-in and this admin hasn't set it up.
  if (await adminNeedsEnrolment(session.user.companyId, session.user.id)) redirect("/mfa-setup");

  const setting = await prisma.setting.findUnique({
    where: { companyId_key: { companyId: session.user.companyId, key: "company_name" } },
  });
  const companyName = setting?.value || process.env.COMPANY_NAME || "Vigilo";
  const collapsed = cookies().get("vigilo-sidebar")?.value === "collapsed";
  const logoUrl = await companyLogoUrl(session.user.companyId);

  // Staging deploys (DEPLOY_STAGE=staging) say so on every page: texts are only logged.
  const staging = process.env.DEPLOY_STAGE === "staging";
  return (
    <AppShell companyName={companyName} logoUrl={logoUrl} initialCollapsed={collapsed}>
      {staging && (
        <div role="status" className="mb-4 rounded-md border border-warning/30 bg-warning/[0.07] px-3 py-2 text-[13px]">
          <span className="font-medium">Staging site.</span> Text messages (roster texts and staff sign-in codes) aren&apos;t sent until Twilio is connected, so staff can&apos;t sign in to the app yet.
        </div>
      )}
      {children}
    </AppShell>
  );
}
