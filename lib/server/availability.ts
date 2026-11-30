// Reading and saving an employee's availability (weekly pattern plus one-off
// unavailable dates). Used by the staff app and the admin employee page.

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getPaySettings } from "@/lib/server/payroll";
import { HHMM, localDay, patternToRows, rowsToView, type AvailabilityView } from "@/lib/scheduling/self-service";

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const dateOnly = (s: string) => new Date(`${s}T00:00:00.000Z`);

export const availabilitySchema = z.object({
  weekly: z
    .array(
      z
        .object({
          dayOfWeek: z.number().int().min(0).max(6),
          mode: z.enum(["any", "all", "off", "hours"]),
          start: z.string().regex(HHMM, "Use a time like 07:30").nullish(),
          end: z.string().regex(HHMM, "Use a time like 17:00").nullish(),
        })
        .refine((d) => d.mode !== "hours" || (d.start && d.end && d.start !== d.end), { message: "Give a start and finish time for each day with specific hours." }),
    )
    .max(7)
    .refine((w) => new Set(w.map((d) => d.dayOfWeek)).size === w.length, { message: "Each day can only appear once." }),
  dates: z
    .array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().trim().max(200).nullish() }))
    .max(120),
});

export async function getAvailability(companyId: string, guardId: string): Promise<AvailabilityView> {
  const { tz } = await getPaySettings(companyId);
  const rows = await prisma.availability.findMany({ where: { companyId, guardId } });
  return rowsToView(
    rows.map((r) => ({ kind: r.kind, dayOfWeek: r.dayOfWeek, date: r.date ? ymd(r.date) : null, startTime: r.startTime, endTime: r.endTime, note: r.note })),
    localDay(new Date(), tz),
  );
}

/**
 * Replace the weekly pattern and the upcoming one-off dates. Past one-off
 * entries are kept as a record; PREFERRED rows (not edited here) are left alone.
 */
export async function saveAvailability(companyId: string, guardId: string, input: z.infer<typeof availabilitySchema>) {
  const { tz } = await getPaySettings(companyId);
  const today = localDay(new Date(), tz);
  const weekly = patternToRows(input.weekly.map((d) => ({ dayOfWeek: d.dayOfWeek, mode: d.mode, start: d.start ?? null, end: d.end ?? null })));
  const dates = Array.from(new Map(input.dates.filter((d) => d.date >= today).map((d) => [d.date, d])).values());
  await prisma.$transaction([
    prisma.availability.deleteMany({ where: { companyId, guardId, kind: { in: ["AVAILABLE", "UNAVAILABLE"] }, date: null } }),
    prisma.availability.deleteMany({ where: { companyId, guardId, kind: { in: ["AVAILABLE", "UNAVAILABLE"] }, date: { gte: dateOnly(today) } } }),
    prisma.availability.createMany({
      data: [
        ...weekly.map((w) => ({ companyId, guardId, kind: w.kind, dayOfWeek: w.dayOfWeek, startTime: w.startTime, endTime: w.endTime })),
        ...dates.map((d) => ({ companyId, guardId, kind: "UNAVAILABLE", date: dateOnly(d.date), note: d.note || null })),
      ],
    }),
  ]);
  return getAvailability(companyId, guardId);
}
