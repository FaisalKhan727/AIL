import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { hit } from "@/lib/rate-limit";
import { verifyQrCode } from "@/lib/attendance/qr";
import { EARLY_CLOCK_IN_MS } from "@/lib/attendance/rules";
import { performAttendance } from "@/lib/server/attendance";
import { guardShiftInclude, serialiseGuardShift } from "@/lib/server/guard-app";

const schema = z.object({
  siteId: z.string().trim().min(1).max(64),
  code: z.string().trim().min(1).max(64),
});

/**
 * Scanned a site's QR code: clock in to this guard's shift there, or clock
 * out if they're already clocked in there. No location needed; the code
 * proves they're at the site.
 */
export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  if (!(await hit(`qr:${auth.guardId}`, 20, 60_000)).ok) return jsonError("Too many scans. Wait a minute and try again.", 429);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("That QR code isn't a Vigilo clock-in code.", 400);
  const { siteId, code } = parsed.data;

  const site = await prisma.site.findFirst({ where: { id: siteId, companyId: auth.companyId }, select: { id: true, name: true, qrSecret: true } });
  if (!site || !site.qrSecret) return jsonError("That QR code isn't for one of your sites.", 404);
  const now = new Date();
  if (!verifyQrCode(site.qrSecret, site.id, code, now.getTime())) {
    return jsonError("That code has expired or isn't valid. Scan the code on the screen again — it changes every minute.", 400);
  }

  // Already clocked in here: this scan clocks out.
  const open = await prisma.shift.findFirst({
    where: { guardId: auth.guardId, clockInAt: { not: null }, clockOutAt: null },
    orderBy: { clockInAt: "desc" },
    select: { id: true, siteId: true },
  });
  let shiftId: string;
  let op: "clock-in" | "clock-out";
  if (open) {
    if (open.siteId !== site.id) return jsonError("Clock out of your current shift first.", 409);
    shiftId = open.id;
    op = "clock-out";
  } else {
    const candidates = await prisma.shift.findMany({
      where: {
        guardId: auth.guardId, siteId: site.id, publishedAt: { not: null }, clockInAt: null,
        status: { in: ["PENDING", "CONFIRMED"] },
        startAt: { lte: new Date(now.getTime() + EARLY_CLOCK_IN_MS) },
        endAt: { gt: now },
      },
      orderBy: { startAt: "asc" },
      select: { id: true, status: true },
    });
    const shift = candidates.find((c) => c.status === "CONFIRMED") ?? candidates[0];
    if (!shift) return jsonError(`You don't have a shift at ${site.name} starting in the next 30 minutes.`, 409);
    shiftId = shift.id;
    op = "clock-in";
  }

  const r = await performAttendance({ companyId: auth.companyId, guardId: auth.guardId, shiftId, op, at: now, method: "QR" });
  if (!r.ok) return jsonError(r.message, r.status, r.details);
  const fresh = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId }, include: guardShiftInclude });
  return NextResponse.json({ action: op, site: site.name, shift: serialiseGuardShift(fresh, now) });
}
