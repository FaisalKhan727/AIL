import { NextResponse } from "next/server";
import { onShiftDeclined } from "@/lib/server/replacement";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { guardShiftInclude, serialiseGuardShift } from "@/lib/server/guard-app";
import { performAttendance } from "@/lib/server/attendance";

const coord = z.number().finite().optional();
const schema = z.object({
  action: z.enum(["confirm", "decline", "clock-in", "clock-out", "break-start", "break-end"]),
  reason: z.string().trim().max(200).optional(),
  lat: coord,
  lng: coord,
  accuracy: z.number().finite().nonnegative().max(100_000).optional(),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("That request wasn't understood. Refresh the app and try again.", 400, parsed.error.flatten());
  const { action, reason, lat, lng, accuracy } = parsed.data;

  const shift = await prisma.shift.findFirst({
    where: { id: params.id, guardId: auth.guardId, publishedAt: { not: null } },
    include: guardShiftInclude,
  });
  if (!shift) return jsonError("Shift not found", 404);

  const now = new Date();
  let geo: unknown = undefined;

  if (action === "confirm" || action === "decline") {
    const state = serialiseGuardShift(shift, now);
    if (!state.canRespond) return jsonError("This shift can no longer be changed here. Contact the office.", 409);
    await prisma.shift.update({
      where: { id: shift.id },
      data:
        action === "confirm"
          ? { status: "CONFIRMED", confirmedAt: now, rejectedAt: null, rejectionReason: null }
          : { status: "REJECTED", rejectedAt: now, confirmedAt: null, rejectionReason: reason || "Declined in app" },
    });
    if (action === "decline") await onShiftDeclined(auth.companyId, shift.id, reason || null);
  } else {
    const r = await performAttendance({
      companyId: auth.companyId, guardId: auth.guardId, shiftId: shift.id,
      op: action, at: now, method: "GPS", lat, lng, accuracy,
    });
    if (!r.ok) return jsonError(r.message, r.status, r.details);
    geo = r.geo;
  }

  const fresh = await prisma.shift.findUniqueOrThrow({ where: { id: shift.id }, include: guardShiftInclude });
  return NextResponse.json({ ...serialiseGuardShift(fresh), geo });
}
