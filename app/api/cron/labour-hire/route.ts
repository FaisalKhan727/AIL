import { timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runLicenceCheck } from "@/lib/server/labour-hire";

// Weekly re-check of every VIC and QLD labour hire licence not checked in the
// last 6 days, one at a time with a pause, so the registers see a trickle of
// individual lookups rather than a bulk download.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 503 });
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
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
  return NextResponse.json({ checked: due.length, changed });
}
