import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";

// Setup progress (from real records) for the getting-started checklist.
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const companyId = auth.companyId;
  const [sites, guards, rosters, published, approved, payRuns, invoices, holidays, rates] = await Promise.all([
    prisma.site.count({ where: { companyId } }),
    prisma.guard.count({ where: { companyId } }),
    prisma.roster.count({ where: { companyId } }),
    prisma.shift.count({ where: { roster: { companyId }, publishedAt: { not: null } } }),
    prisma.shift.count({ where: { roster: { companyId }, tsStatus: "APPROVED" } }),
    prisma.payRun.count({ where: { companyId } }),
    prisma.invoice.count({ where: { companyId } }),
    prisma.publicHoliday.count({ where: { companyId } }),
    prisma.guard.count({ where: { companyId, active: true, payRate: null } }),
  ]);
  return NextResponse.json({
    steps: [
      { key: "sites", label: "Add your locations", done: sites > 0, href: "/sites" },
      { key: "staff", label: "Add or import your employees", done: guards > 0, href: "/guards" },
      { key: "rates", label: "Set every employee's pay rate", done: guards > 0 && rates === 0, href: "/guards" },
      { key: "holidays", label: "Load public holidays for your state", done: holidays > 0, href: "/payroll" },
      { key: "roster", label: "Build and publish a roster", done: rosters > 0 && published > 0, href: "/rosters" },
      { key: "timesheets", label: "Approve your first timesheets", done: approved > 0, href: "/timesheets" },
      { key: "payrun", label: "Run payroll", done: payRuns > 0, href: "/payroll" },
      { key: "invoice", label: "Invoice a client", done: invoices > 0, href: "/invoicing" },
    ],
  });
}

const schema = z.object({
  kind: z.enum(["IDEA", "PROBLEM", "QUESTION"]),
  message: z.string().trim().min(5, "Tell us a little more").max(4000),
  page: z.string().max(200).optional(),
});

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const recent = await prisma.feedback.count({ where: { companyId: auth.companyId, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (recent >= 20) return jsonError("That's a lot of messages in an hour. Please try again later.", 429);
  const f = await prisma.feedback.create({
    data: { companyId: auth.companyId, adminId: auth.session.user.id, name: auth.session.user.name || "Admin", email: auth.session.user.email ?? null, ...parsed.data },
  });
  return NextResponse.json({ id: f.id }, { status: 201 });
}
