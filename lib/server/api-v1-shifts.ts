// Shift writes through the public API: the same checks as the console
// (company scoping, the conflict gate, pay/invoice locks) and the same
// change history, then a webhook event.
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { generateConfirmCode } from "@/lib/codes";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { emit } from "@/lib/server/webhooks";
import { notFound, v1Error, type ApiContext } from "@/lib/server/api-v1";
import { shiftOut, shiftSelect } from "@/lib/server/api-v1-shapes";

const isoTime = z.string().refine((s) => !Number.isNaN(Date.parse(s)) && /T/.test(s), "Use an ISO 8601 date-time, e.g. 2026-12-01T09:00:00+11:00");

export const createShiftSchema = z.object({
  siteId: z.string().min(1).max(64),
  employeeId: z.string().min(1).max(64).nullish(),
  startAt: isoTime,
  endAt: isoTime,
  rosterId: z.string().min(1).max(64).optional(),
  role: z.string().max(100).nullish(),
  notes: z.string().max(2000).nullish(),
  // Licence blocks can be overridden with a reason, as in the console.
  complianceOverride: z.string().trim().min(3).max(300).optional(),
}).strict();

export const updateShiftSchema = z.object({
  siteId: z.string().min(1).max(64).optional(),
  employeeId: z.string().min(1).max(64).nullable().optional(),
  startAt: isoTime.optional(),
  endAt: isoTime.optional(),
  role: z.string().max(100).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  status: z.literal("CANCELLED").optional(),
  complianceOverride: z.string().trim().min(3).max(300).optional(),
}).strict();

const invalid = (e: z.ZodError) => v1Error("invalid_request", e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "), 400);

async function newConfirmCode(): Promise<string> {
  for (let i = 0; i < 25; i++) {
    const code = generateConfirmCode();
    if (!(await prisma.shift.findUnique({ where: { confirmCode: code }, select: { id: true } }))) return code;
  }
  throw new Error("could not generate a confirm code");
}

function conflictResponse(gate: Awaited<ReturnType<typeof conflictGate>>) {
  return NextResponse.json({
    error: { code: gate.needsOverride ? "licence_override_required" : "conflict", message: gate.error },
    conflicts: gate.results.flat().map((c) => ({ code: c.code, severity: c.severity, message: c.message })),
  }, { status: 409 });
}

export async function createShift(ctx: ApiContext, req: Request) {
  const parsed = createShiftSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return invalid(parsed.error);
  const d = parsed.data;
  const start = new Date(d.startAt), end = new Date(d.endAt);
  if (end <= start) return v1Error("invalid_request", "endAt must be after startAt.", 400);
  if (end.getTime() - start.getTime() > 24 * 3_600_000) return v1Error("invalid_request", "A shift can't be longer than 24 hours.", 400);
  const site = await prisma.site.findFirst({ where: { id: d.siteId, companyId: ctx.companyId }, select: { id: true, name: true } });
  if (!site) return notFound("Site");
  if (d.employeeId && !(await prisma.guard.findFirst({ where: { id: d.employeeId, companyId: ctx.companyId }, select: { id: true } }))) return notFound("Employee");
  const roster = d.rosterId
    ? await prisma.roster.findFirst({ where: { id: d.rosterId, companyId: ctx.companyId } })
    : await prisma.roster.findFirst({ where: { companyId: ctx.companyId, status: { not: "ARCHIVED" }, startDate: { lte: start }, endDate: { gte: new Date(start.getTime() - 86_400_000) } }, orderBy: { startDate: "desc" } });
  if (!roster) return d.rosterId ? notFound("Roster") : v1Error("no_roster", "No roster covers this date. Create one in the console or pass rosterId.", 422);

  const gate = await conflictGate(ctx.companyId, [{ guardId: d.employeeId ?? null, siteId: site.id, start, end }], d.complianceOverride ?? null);
  if (gate.error) return conflictResponse(gate);
  const notes = gate.licenceOverridden ? `${d.notes ?? ""}\n[Licence override by ${ctx.actor.actorName}: ${d.complianceOverride}]`.trim() : d.notes ?? null;
  const shift = await prisma.shift.create({
    data: { rosterId: roster.id, companyId: ctx.companyId, guardId: d.employeeId ?? null, siteId: site.id, startAt: start, endAt: end, role: d.role ?? null, notes, confirmCode: await newConfirmCode() },
    select: shiftSelect,
  });
  await logChanges(ctx.companyId, ctx.actor.actorName ?? "API", [{ shiftId: shift.id, rosterId: roster.id, action: "CREATE", summary: `${d.employeeId ? "Shift" : "Open shift"} at ${site.name} (API)`, after: { guardId: shift.guardId, start, end } }]);
  const out = shiftOut(shift);
  await emit(ctx.companyId, "shift.created", out);
  return NextResponse.json({ data: out, warnings: gate.warnings }, { status: 201 });
}

export async function updateShift(ctx: ApiContext, id: string, req: Request) {
  const cur = await prisma.shift.findFirst({ where: { id, roster: { companyId: ctx.companyId } } });
  if (!cur) return notFound("Shift");
  const parsed = updateShiftSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return invalid(parsed.error);
  const d = parsed.data;
  if (cur.payRunId || cur.invoiceId) return v1Error("locked", `This shift has been ${cur.payRunId ? "paid" : "invoiced"} and can't be changed.`, 409);
  if (d.siteId && !(await prisma.site.findFirst({ where: { id: d.siteId, companyId: ctx.companyId }, select: { id: true } }))) return notFound("Site");
  if (d.employeeId && !(await prisma.guard.findFirst({ where: { id: d.employeeId, companyId: ctx.companyId }, select: { id: true } }))) return notFound("Employee");
  const start = d.startAt ? new Date(d.startAt) : cur.startAt;
  const end = d.endAt ? new Date(d.endAt) : cur.endAt;
  if (end <= start) return v1Error("invalid_request", "endAt must be after startAt.", 400);
  const guardId = d.employeeId !== undefined ? d.employeeId : cur.guardId;
  const siteId = d.siteId ?? cur.siteId;
  if (d.status !== "CANCELLED") {
    const gate = await conflictGate(ctx.companyId, [{ id: cur.id, guardId, siteId, start, end, breakMins: cur.breakMins }], d.complianceOverride ?? null);
    if (gate.error) return conflictResponse(gate);
  }
  const reassigned = guardId !== cur.guardId;
  const shift = await prisma.shift.update({
    where: { id: cur.id },
    data: {
      siteId, guardId, startAt: start, endAt: end,
      role: d.role === undefined ? undefined : d.role,
      notes: d.notes === undefined ? undefined : d.notes,
      ...(d.status ? { status: d.status } : {}),
      // Someone new hasn't seen or accepted it: back to awaiting confirmation.
      ...(reassigned ? { status: d.status ?? "PENDING", publishedAt: null, confirmedAt: null, rejectedAt: null, rejectionReason: null, claimedAt: null } : {}),
    },
    select: shiftSelect,
  });
  const moved = start.getTime() !== cur.startAt.getTime() || end.getTime() !== cur.endAt.getTime() || siteId !== cur.siteId;
  await logChanges(ctx.companyId, ctx.actor.actorName ?? "API", [{
    shiftId: shift.id, rosterId: shift.rosterId,
    action: d.status === "CANCELLED" ? "CANCEL" : reassigned ? (guardId ? "ASSIGN" : "UNASSIGN") : moved ? "MOVE" : "EDIT",
    summary: `${d.status === "CANCELLED" ? "Cancelled" : reassigned ? "Reassigned" : moved ? "Times or location changed" : "Details changed"} (API)`,
    before: { guardId: cur.guardId, siteId: cur.siteId, start: cur.startAt, end: cur.endAt },
    after: { guardId: shift.guardId, siteId: shift.siteId, start: shift.startAt, end: shift.endAt },
  }]);
  const out = shiftOut(shift);
  await emit(ctx.companyId, "shift.updated", out);
  return NextResponse.json({ data: out });
}
