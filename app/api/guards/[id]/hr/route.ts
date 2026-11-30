import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { PAPERWORK, paperworkFor, parsePaperwork } from "@/lib/hr";
import { actorName, dateOnly, requireEmployee, syncDetectedItems, ymd } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use yyyy-MM-dd").nullable().optional();
const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));

const patchSchema = z.object({
  startDate: day,
  endDate: day,
  positionTitle: text(120),
  awardClassification: text(200),
  standardHours: z.number().min(0).max(80).nullable().optional(),
  probationEndDate: day,
  reportingManagerId: z.string().nullable().optional(),
  workLocationIds: z.array(z.string()).max(200).optional(),
  dateOfBirth: day,
  address: text(300),
  personalEmail: z.string().trim().email().max(200).nullable().optional().or(z.literal("").transform(() => null)),
  rightToWork: z.enum(["CITIZEN", "PERMANENT_RESIDENT", "VISA"]).nullable().optional(),
  visaType: text(120),
  visaExpiry: day,
  /** { key: "yyyy-MM-dd" | null }: received / provided on that date, or not yet. */
  paperwork: z.record(z.string(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()).optional(),
  // Fields on the employee record itself, edited from the HR tab.
  employmentType: z.enum(["CASUAL", "PART_TIME", "FULL_TIME"]).optional(),
  payrollRef: text(40),
}).strict();

/** Personal details: changed-field names go in the audit log, never the values. */
const PERSONAL = new Set(["dateOfBirth", "address", "personalEmail", "rightToWork", "visaType", "visaExpiry"]);

async function load(guardId: string, companyId: string) {
  const [profile, guard, admins, sites] = await Promise.all([
    prisma.employeeProfile.findUnique({ where: { guardId } }),
    prisma.guard.findUniqueOrThrow({ where: { id: guardId }, select: { employmentType: true, payrollRef: true } }),
    prisma.adminUser.findMany({ where: { companyId, disabledAt: null }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } }),
    prisma.site.findMany({ where: { companyId, active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const paper = parsePaperwork(profile?.paperwork);
  return {
    employmentType: guard.employmentType,
    payrollRef: guard.payrollRef,
    startDate: ymd(profile?.startDate), endDate: ymd(profile?.endDate),
    positionTitle: profile?.positionTitle ?? null,
    awardClassification: profile?.awardClassification ?? null,
    standardHours: profile?.standardHours != null ? Number(profile.standardHours) : null,
    probationEndDate: ymd(profile?.probationEndDate),
    reportingManagerId: profile?.reportingManagerId ?? null,
    workLocationIds: profile?.workLocationIds ?? [],
    dateOfBirth: ymd(profile?.dateOfBirth),
    address: profile?.address ?? null,
    personalEmail: profile?.personalEmail ?? null,
    rightToWork: profile?.rightToWork ?? null,
    visaType: profile?.visaType ?? null,
    visaExpiry: ymd(profile?.visaExpiry),
    paperwork: paperworkFor(guard.employmentType).map((p) => ({ ...p, receivedAt: paper[p.key]?.at ?? null, recordedBy: paper[p.key]?.by ?? null })),
    updatedAt: profile?.updatedAt ?? null,
    options: { admins, sites },
  };
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  return NextResponse.json(await load(r.guard.id, r.auth.companyId));
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  const { auth, guard } = r;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400, parsed.error.flatten());
  const d = parsed.data;

  if (d.reportingManagerId && !(await prisma.adminUser.findFirst({ where: { id: d.reportingManagerId, companyId: auth.companyId }, select: { id: true } }))) return jsonError("Choose a manager from your company", 400);
  if (d.workLocationIds?.length) {
    const n = await prisma.site.count({ where: { id: { in: d.workLocationIds }, companyId: auth.companyId } });
    if (n !== new Set(d.workLocationIds).size) return jsonError("Choose locations from your company", 400);
  }
  if (d.startDate && d.endDate && d.endDate < d.startDate) return jsonError("The end date is before the start date", 400);

  const existing = await prisma.employeeProfile.findUnique({ where: { guardId: guard.id } });
  const data: Prisma.EmployeeProfileUncheckedUpdateInput = {};
  const changed: string[] = [];
  const setDay = (k: "startDate" | "endDate" | "probationEndDate" | "dateOfBirth" | "visaExpiry") => {
    if (d[k] === undefined) return;
    const v = dateOnly(d[k]);
    if ((existing?.[k]?.getTime() ?? null) === (v?.getTime() ?? null)) return;
    data[k] = v;
    changed.push(k);
  };
  (["startDate", "endDate", "probationEndDate", "dateOfBirth", "visaExpiry"] as const).forEach(setDay);
  if (changed.includes("visaExpiry")) data.visaLastAlertDays = null; // a new expiry gets its reminders again
  for (const k of ["positionTitle", "awardClassification", "reportingManagerId", "address", "personalEmail", "rightToWork", "visaType"] as const) {
    if (d[k] === undefined || (existing?.[k] ?? null) === d[k]) continue;
    data[k] = d[k];
    changed.push(k);
  }
  if (d.standardHours !== undefined && (existing?.standardHours != null ? Number(existing.standardHours) : null) !== d.standardHours) {
    data.standardHours = d.standardHours;
    changed.push("standardHours");
  }
  if (d.workLocationIds) { data.workLocationIds = Array.from(new Set(d.workLocationIds)); changed.push("workLocationIds"); }
  if (d.paperwork) {
    const known = new Set(PAPERWORK.map((p) => p.key));
    const paper = parsePaperwork(existing?.paperwork);
    const who = actorName(auth);
    for (const [k, v] of Object.entries(d.paperwork)) {
      if (!known.has(k)) return jsonError(`Unknown paperwork item ${k}`, 400);
      if (v === null) { if (paper[k]) { delete paper[k]; changed.push(`paperwork.${k}`); } }
      else if (paper[k]?.at !== v) { paper[k] = { at: v, by: who }; changed.push(`paperwork.${k}`); }
    }
    data.paperwork = paper;
  }

  const guardData: Prisma.GuardUpdateInput = {};
  if (d.employmentType && d.employmentType !== guard.employmentType) { guardData.employmentType = d.employmentType; changed.push("employmentType"); }
  if (d.payrollRef !== undefined && (guard.payrollRef ?? null) !== d.payrollRef) { guardData.payrollRef = d.payrollRef; changed.push("payrollRef"); }

  if (!changed.length) return NextResponse.json(await load(guard.id, auth.companyId));
  await prisma.$transaction([
    prisma.employeeProfile.upsert({
      where: { guardId: guard.id },
      update: data,
      create: { ...(data as Prisma.EmployeeProfileUncheckedCreateInput), guardId: guard.id, companyId: auth.companyId },
    }),
    ...(Object.keys(guardData).length ? [prisma.guard.update({ where: { id: guard.id }, data: guardData })] : []),
  ]);
  await auditAdmin(auth, "hr.profile_updated", {
    targetType: "GUARD", targetId: guard.id,
    summary: `Updated HR details for ${guard.firstName} ${guard.lastName}: ${changed.join(", ")}`,
    meta: { fields: changed, personal: changed.some((c) => PERSONAL.has(c)) },
  });
  if (changed.some((c) => c.startsWith("paperwork."))) await syncDetectedItems(guard.id);
  return NextResponse.json(await load(guard.id, auth.companyId));
}
