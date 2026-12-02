import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { invoiceTotals, jobBillable } from "@/lib/ops";
import { docLabel, priceShift, staticGuardLines, type BillableShift, type InvoiceDetail, type SiteRates } from "@/lib/billing";
import { actualTimes, getPaySettings, holidaySet, periodBounds } from "@/lib/server/payroll";
import { allocateInvoiceNumber, getDocSettings } from "@/lib/server/documents";
import { formatInTimeZone } from "date-fns-tz";
import { billableForClient, proposedTimes } from "@/lib/client-timesheets";
import { invoiceRequiresClientApproval } from "@/lib/server/client-timesheets";

export const invoiceInclude = {
  client: true,
  lines: { orderBy: [{ position: "asc" }, { id: "asc" }] },
  payments: { orderBy: { paidOn: "asc" } },
} satisfies Prisma.InvoiceInclude;
type Row = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

export function serialiseInvoice(inv: Row) {
  const lines = inv.lines.map((l) => ({ ...l, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), amount: Math.round(Number(l.quantity) * Number(l.unitPrice) * 100) / 100 }));
  const totals = invoiceTotals(lines, Number(inv.gstRate));
  const payments = inv.payments.map((p) => ({ ...p, amount: Number(p.amount) }));
  const amountPaid = Math.round(payments.reduce((n, p) => n + p.amount, 0) * 100) / 100;
  const balance = Math.round((totals.total - amountPaid) * 100) / 100;
  const overdue = inv.status === "SENT" && inv.dueAt && inv.dueAt.getTime() < Date.now() && balance > 0;
  const displayStatus = overdue ? "OVERDUE" : inv.status === "SENT" && amountPaid > 0 ? "PART_PAID" : inv.status;
  return { ...inv, label: docLabel(inv.prefix, inv.number), gstRate: Number(inv.gstRate), lines, payments, amountPaid, balance, displayStatus, ...totals };
}

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));
type RateCols = { billRate: Prisma.Decimal | null; billRateSat: Prisma.Decimal | null; billRateSun: Prisma.Decimal | null; billRatePh: Prisma.Decimal | null; billRateNight: Prisma.Decimal | null };
export const siteRates = (s: RateCols): SiteRates => ({
  base: num(s.billRate), saturday: num(s.billRateSat), sunday: num(s.billRateSun), publicHoliday: num(s.billRatePh), night: num(s.billRateNight),
});
export const rateSelect = { billRate: true, billRateSat: true, billRateSun: true, billRatePh: true, billRateNight: true } as const;

/**
 * Approved guard hours that haven't been billed, priced at each site's bill
 * rates (penalty rates for Saturday, Sunday, public holidays and nights when
 * the site has them). Sites with hours but no base rate are reported so the
 * office can set one. Pass clientId null for every client's sites.
 */
export async function billableShifts(companyId: string, clientId: string | null, start: string, end: string) {
  const [{ tz, homeState }, holidays, docs] = await Promise.all([getPaySettings(companyId), holidaySet(companyId), getDocSettings(companyId)]);
  const night = { start: docs.template.nightStart, end: docs.template.nightEnd };
  const { from, to } = periodBounds(start, end, tz);
  const requireApproval = await invoiceRequiresClientApproval(companyId);
  const all = await prisma.shift.findMany({
    where: {
      companyId,
      tsStatus: "APPROVED",
      invoiceId: null,
      guardId: { not: null },
      site: clientId ? { companyId, clientId } : { companyId, clientId: { not: null } },
      startAt: { gte: from, lt: to },
    },
    include: {
      site: { select: { name: true, clientId: true, state: true, ...rateSelect } }, guard: { select: { firstName: true, lastName: true } },
      // Client timesheet approval (lib/server/client-timesheets.ts).
      clientApproval: { select: { status: true, approvedStart: true, approvedEnd: true, approvedBreakMins: true } },
      clientQueries: { where: { OR: [{ status: "OPEN" }, { status: "ACCEPTED", billingOnly: true }] }, orderBy: { decidedAt: "desc" }, select: { status: true, proposedStart: true, proposedEnd: true, proposedBreakMins: true } },
    },
    orderBy: { startAt: "asc" },
  });
  // Open client queries always hold a shift back; with client approval
  // required, so does anything the client hasn't approved.
  let awaitingClient = 0;
  let queried = 0;
  const shifts = all.filter((s) => {
    const v = billableForClient({ ...s, openQueries: s.clientQueries.filter((q) => q.status === "OPEN").length, approval: s.clientApproval }, requireApproval);
    if (v === "QUERIED") queried++;
    if (v === "AWAITING_CLIENT") awaitingClient++;
    return v === "OK";
  });
  const unratedByClient = new Map<string, Set<string>>();
  const rows: (BillableShift & { clientId: string })[] = [];
  for (const s of shifts) {
    const cid = s.site.clientId!;
    if (s.site.billRate === null) { unratedByClient.set(cid, (unratedByClient.get(cid) ?? new Set()).add(s.site.name)); continue; }
    // A client's query accepted for billing only (the shift was already paid) sets the billed hours.
    const billed = s.clientQueries.find((q) => q.status === "ACCEPTED");
    const t = billed ? proposedTimes(billed, { ...actualTimes(s), breakMins: s.breakMins }) : { ...actualTimes(s), breakMins: s.breakMins };
    const parts = priceShift({ start: t.start, end: t.end, breakMins: t.breakMins, state: s.site.state ?? homeState }, siteRates(s.site), holidays, tz, night);
    rows.push({
      id: s.id,
      clientId: cid,
      date: formatInTimeZone(t.start, tz, "yyyy-MM-dd"),
      startTime: formatInTimeZone(t.start, tz, "HH:mm"),
      endTime: formatInTimeZone(t.end, tz, "HH:mm"),
      siteName: s.site.name,
      guardName: s.guard ? `${s.guard.firstName} ${s.guard.lastName}` : "",
      role: s.role,
      parts,
      hours: Math.round(parts.reduce((n, p) => n + p.hours, 0) * 100) / 100,
      amount: Math.round(parts.reduce((n, p) => n + p.amount, 0) * 100) / 100,
    });
  }
  const unratedSites = Array.from(new Set(Array.from(unratedByClient.values()).flatMap((x) => Array.from(x))));
  return { shifts: rows, unratedSites, unratedByClient, clientHold: { requireApproval, awaitingClient, queried } };
}

export interface CreateInvoiceInput {
  clientId: string;
  periodStart: Date;
  periodEnd: Date;
  jobIds: string[];
  shiftIds: string[];
  extraLines: { description: string; quantity: number; unitPrice: number }[];
  notes?: string | null;
  /** Override the client's line detail setting for this invoice. */
  detail?: InvoiceDetail;
}

export class InvoiceError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/**
 * Create a draft invoice. Amounts are re-derived on the server from the
 * timesheets and jobs, never taken from the browser, and each timesheet and
 * job is locked to the invoice (invoiceId) so it can only be billed once.
 */
export async function createInvoice(companyId: string, d: CreateInvoiceInput) {
  if (d.periodEnd < d.periodStart) throw new InvoiceError("The period ends before it starts.");
  const client = await prisma.client.findFirst({ where: { id: d.clientId, companyId } });
  if (!client) throw new InvoiceError("client not found", 404);
  const ymd = (x: Date) => x.toISOString().slice(0, 10);
  const available = d.jobIds.length ? await billableJobs(companyId, client.id, d.periodStart, d.periodEnd) : [];
  const chosen = available.filter((j) => d.jobIds.includes(j.id));
  if (chosen.length !== d.jobIds.length) throw new InvoiceError("Some of those patrol jobs are no longer billable. Reload and try again.", 409);
  const hourly = d.shiftIds.length ? (await billableShifts(companyId, client.id, ymd(d.periodStart), ymd(d.periodEnd))).shifts : [];
  const chosenShifts = hourly.filter((s) => d.shiftIds.includes(s.id));
  if (chosenShifts.length !== d.shiftIds.length) throw new InvoiceError("Some of those timesheets are no longer billable. Reload and try again.", 409);
  if (chosen.length === 0 && chosenShifts.length === 0 && d.extraLines.length === 0) throw new InvoiceError("An invoice needs at least one line.");
  const mode: InvoiceDetail = d.detail ?? (client.invoiceDetail === "WEEKLY_SUMMARY" ? "WEEKLY_SUMMARY" : "PER_SHIFT");
  const { template } = await getDocSettings(companyId);
  const dateOrNull = (s: string | null) => (s ? new Date(`${s}T00:00:00.000Z`) : null);

  const lines: Prisma.InvoiceLineCreateWithoutInvoiceInput[] = [
    ...staticGuardLines(chosenShifts, mode).map((l) => ({
      description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, shiftId: l.shiftId,
      serviceDate: dateOrNull(l.serviceDate), siteName: l.siteName, guardName: l.guardName, startTime: l.startTime, endTime: l.endTime, rateType: l.rateType,
    })),
    ...chosen.map((j) => ({
      description: `${j.code} ${j.name}${j.status === "PARTIAL" ? ` (partial: ${j.scanned}/${j.stopCount} stops)` : ""}`,
      quantity: 1, unitPrice: j.amount, jobId: j.id, serviceDate: dateOrNull(j.date),
    })),
    ...d.extraLines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice })),
  ].map((l, i) => ({ ...l, position: i }));

  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const inv = await tx.invoice.create({
          data: {
            companyId,
            number: await allocateInvoiceNumber(tx, companyId),
            prefix: template.invoicePrefix,
            clientId: client.id,
            periodStart: d.periodStart,
            periodEnd: d.periodEnd,
            notes: d.notes ?? null,
            lines: { create: lines },
          },
        });
        if (chosen.length) await tx.patrolJob.updateMany({ where: { id: { in: chosen.map((j) => j.id) }, invoiceId: null }, data: { invoiceId: inv.id } });
        const linked = await tx.shift.updateMany({ where: { id: { in: chosenShifts.map((s) => s.id) }, invoiceId: null }, data: { invoiceId: inv.id } });
        if (linked.count !== chosenShifts.length) throw new InvoiceError("Some timesheets were just billed on another invoice. Reload and try again.", 409);
        return inv;
      });
    } catch (e) {
      // Two invoices created at the same moment can pick the same number.
      if (attempt < 3 && (e as { code?: string }).code === "P2002") continue;
      throw e;
    }
  }
}

/** Finished patrol jobs for a client's runs that haven't been invoiced yet. */
export async function billableJobs(companyId: string, clientId: string, from: Date, to: Date) {
  const jobs = await prisma.patrolJob.findMany({
    where: { companyId, invoiceId: null, status: { in: ["COMPLETED", "PARTIAL"] }, date: { gte: from, lte: to }, run: { clientId } },
    include: { run: { select: { code: true, name: true } }, scans: { select: { status: true } } },
    orderBy: { date: "asc" },
  });
  return jobs.map((j) => {
    const scanned = j.scans.filter((s) => s.status === "SCANNED").length;
    return {
      id: j.id,
      date: j.date.toISOString().slice(0, 10),
      code: j.run.code,
      name: j.run.name,
      status: j.status,
      scanned,
      stopCount: j.stopCount,
      rate: Number(j.rate),
      amount: jobBillable({ status: j.status, rate: Number(j.rate), stopCount: j.stopCount, scanned }),
    };
  });
}
