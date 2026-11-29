import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { normalisePhone } from "@/lib/phone";

// Global search for the command palette: employees, locations, clients and
// invoices in the signed-in company, a handful of each.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 80);
  if (q.length < 2) return NextResponse.json({ results: [] });
  const ci = { contains: q, mode: "insensitive" as const };
  const phone = normalisePhone(q);
  const words = q.split(/\s+/).filter(Boolean);
  const [guards, sites, clients, invoices] = await Promise.all([
    prisma.guard.findMany({
      where: {
        companyId: auth.companyId,
        OR: [
          { firstName: ci }, { lastName: ci }, { email: ci }, { licenceNumber: ci }, { payrollRef: ci },
          ...(phone ? [{ phone }] : []),
          ...(words.length === 2 ? [{ AND: [{ firstName: { contains: words[0], mode: "insensitive" as const } }, { lastName: { contains: words[1], mode: "insensitive" as const } }] }] : []),
        ],
      },
      select: { id: true, firstName: true, lastName: true, phone: true, active: true },
      take: 6,
      orderBy: [{ active: "desc" }, { firstName: "asc" }],
    }),
    prisma.site.findMany({ where: { companyId: auth.companyId, OR: [{ name: ci }, { address: ci }] }, select: { id: true, name: true, address: true }, take: 5 }),
    prisma.client.findMany({ where: { companyId: auth.companyId, name: ci }, select: { id: true, name: true }, take: 4 }),
    /^\d+$/.test(q.replace(/^INV-?/i, ""))
      ? prisma.invoice.findMany({ where: { companyId: auth.companyId, number: Number(q.replace(/^INV-?/i, "")) }, select: { id: true, number: true, status: true }, take: 3 })
      : Promise.resolve([] as { id: string; number: number; status: string }[]),
  ]);
  return NextResponse.json({
    results: [
      ...guards.map((g) => ({ type: "Employee", id: g.id, title: `${g.firstName} ${g.lastName}`, sub: `${g.phone}${g.active ? "" : " · inactive"}`, href: `/guards/${g.id}` })),
      ...sites.map((s) => ({ type: "Location", id: s.id, title: s.name, sub: s.address, href: `/sites/${s.id}` })),
      ...clients.map((c) => ({ type: "Client", id: c.id, title: c.name, sub: "", href: `/clients` })),
      ...invoices.map((i) => ({ type: "Invoice", id: i.id, title: `INV-${i.number}`, sub: i.status.toLowerCase(), href: `/invoicing/${i.id}` })),
    ],
  });
}
