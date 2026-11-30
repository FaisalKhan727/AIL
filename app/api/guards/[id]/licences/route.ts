import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { licenceInclude, serialiseLicence } from "@/lib/server/licences";
import { registerFor } from "@/lib/licences";
import { requireEmployee, ymd } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

/**
 * Every credential the employee holds, with verification details and the
 * full event history, for the Licences tab. The legacy single licence on the
 * employee record is returned too, for records that predate the registry.
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: false });
  if ("error" in r) return r.error;
  const { guard } = r;
  const rows = await prisma.licence.findMany({
    where: { guardId: guard.id, companyId: r.auth.companyId },
    include: { ...licenceInclude, events: { orderBy: { at: "desc" }, take: 100 } },
    orderBy: [{ expiryDate: "asc" }],
  });
  return NextResponse.json({
    licences: rows.map((l) => {
      const s = serialiseLicence(l);
      const reg = registerFor(l.state);
      // VIC security licences are looked up on the LARS register automatically (lib/licence-register.ts).
      return { ...s, register: { regulator: reg.regulator, lookupUrl: reg.lookupUrl, automated: s.security && l.state === "VIC" }, events: l.events };
    }),
    legacy: rows.length === 0 && guard.licenceNumber ? { number: guard.licenceNumber, expiryDate: ymd(guard.licenceExpiry) } : null,
  });
}
