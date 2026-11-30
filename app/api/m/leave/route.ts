import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { getPaySettings } from "@/lib/server/payroll";
import { shiftsInLeave } from "@/lib/server/self-service";
import { LEAVE_TYPES, daysInclusive, localDay } from "@/lib/scheduling/self-service";

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const dateOnly = (s: string) => new Date(`${s}T00:00:00.000Z`);
const validDay = (s: string) => YMD.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && ymd(dateOnly(s)) === s;

const clashOut = (s: Awaited<ReturnType<typeof shiftsInLeave>>[number]) => ({ id: s.id, startAt: s.startAt, endAt: s.endAt, site: s.site });

// My leave requests, or (with ?from=&to=) the shifts I'm rostered on in a range.
export async function GET(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (from || to) {
    if (!validDay(from) || !validDay(to) || to < from) return jsonError("Choose a start date and an end date on or after it.", 400);
    if (daysInclusive(from, to) > 366) return jsonError("Leave can be requested up to a year at a time.", 400);
    const clashes = await shiftsInLeave(auth.companyId, auth.guardId, from, to);
    return NextResponse.json({ clashes: clashes.map(clashOut) });
  }
  const rows = await prisma.leaveRequest.findMany({
    where: { companyId: auth.companyId, guardId: auth.guardId },
    orderBy: { startDate: "desc" },
    take: 40,
  });
  return NextResponse.json({
    requests: rows.map((r) => ({
      id: r.id, type: r.type, status: r.status, note: r.note,
      startDate: ymd(r.startDate), endDate: ymd(r.endDate), days: daysInclusive(ymd(r.startDate), ymd(r.endDate)),
      createdAt: r.createdAt, decidedAt: r.decidedAt,
    })),
  });
}

const createSchema = z.object({
  type: z.enum(LEAVE_TYPES),
  startDate: z.string().refine(validDay, "Choose a start date."),
  endDate: z.string().refine(validDay, "Choose an end date."),
  note: z.string().trim().max(500).nullish(),
});

export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const { companyId, guardId } = auth;
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Check the dates and try again.", 400);
  const { type, startDate, endDate, note } = parsed.data;
  if (endDate < startDate) return jsonError("The last day of leave can't be before the first.", 400);
  if (daysInclusive(startDate, endDate) > 366) return jsonError("Leave can be requested up to a year at a time.", 400);
  const { tz } = await getPaySettings(companyId);
  if (startDate < localDay(new Date(), tz)) return jsonError("Leave can't start in the past. Talk to the office about past absences.", 400);

  const overlap = await prisma.leaveRequest.findFirst({
    where: { companyId, guardId, status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: dateOnly(endDate) }, endDate: { gte: dateOnly(startDate) } },
  });
  if (overlap) return jsonError(`You already have ${overlap.status === "APPROVED" ? "approved" : "a pending request for"} leave from ${ymd(overlap.startDate)} to ${ymd(overlap.endDate)}.`, 409);

  const row = await prisma.leaveRequest.create({
    data: { companyId, guardId, type, startDate: dateOnly(startDate), endDate: dateOnly(endDate), note: note || null },
  });
  const clashes = await shiftsInLeave(companyId, guardId, startDate, endDate);
  return NextResponse.json({ id: row.id, status: row.status, clashes: clashes.map(clashOut) });
}
