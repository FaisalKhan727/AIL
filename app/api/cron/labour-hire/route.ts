import { cronRoute } from "@/lib/cron";
import { prisma } from "@/lib/prisma";
import { runLicenceCheck } from "@/lib/server/labour-hire";

export const dynamic = "force-dynamic";

// Weekly re-check of every VIC and QLD labour hire licence not checked in the
// last 6 days, one at a time with a pause, so the registers see a trickle of
// individual lookups rather than a bulk download.
async function run() {
  const due = await prisma.labourHireLicence.findMany({
    where: { state: { in: ["VIC", "QLD"] }, OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(Date.now() - 6 * 86_400_000) } }] },
    select: { id: true },
    take: 200,
  });
  let changed = 0;
  for (const l of due) {
    const before = await prisma.labourHireLicence.findUnique({ where: { id: l.id }, select: { status: true } });
    const after = await runLicenceCheck(l.id, "Weekly check");
    if (before?.status !== after.status) changed++;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { checked: due.length, changed };
}

export const GET = cronRoute("labour-hire", run);
