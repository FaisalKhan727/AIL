// Read endpoints of the public API. Each takes the authenticated context and
// returns a Response; every query is scoped to ctx.companyId, so an id from
// another company is simply not found.
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { afterId, iso, isoDateParam, notFound, pageOf, readPage, v1Error, type ApiContext } from "@/lib/server/api-v1";
import { invoiceOut, shiftOut, shiftSelect, timesheetOut, clientApprovalSelect } from "@/lib/server/api-v1-shapes";

const bool = (v: string | null) => (v === "true" ? true : v === "false" ? false : undefined);

// ---- Employees
const employeeSelect = {
  id: true, firstName: true, lastName: true, email: true, phone: true, active: true, employmentType: true,
  payrollRef: true, externalEmployeeId: true, licenceNumber: true, licenceExpiry: true, createdAt: true,
} as const;
type EmployeeRow = Prisma.GuardGetPayload<{ select: typeof employeeSelect }>;
const employeeOut = (g: EmployeeRow) => ({
  id: g.id, object: "employee", firstName: g.firstName, lastName: g.lastName, email: g.email, phone: g.phone, active: g.active,
  employmentType: g.employmentType, payrollRef: g.payrollRef, externalId: g.externalEmployeeId,
  licenceNumber: g.licenceNumber, licenceExpiry: iso(g.licenceExpiry), createdAt: iso(g.createdAt),
});

export async function listEmployees(ctx: ApiContext) {
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const active = bool(ctx.url.searchParams.get("active"));
  const rows = await prisma.guard.findMany({
    where: { companyId: ctx.companyId, ...(active === undefined ? {} : { active }), ...afterId(page) },
    orderBy: { id: "asc" }, take: page.limit + 1, select: employeeSelect,
  });
  return pageOf(rows, page.limit, (r) => [r.id], employeeOut);
}

export async function getEmployee(ctx: ApiContext, id: string) {
  const g = await prisma.guard.findFirst({ where: { id, companyId: ctx.companyId }, select: employeeSelect });
  return g ? NextResponse.json({ data: employeeOut(g) }) : notFound("Employee");
}

// ---- Sites
const siteSelect = { id: true, name: true, address: true, state: true, clientId: true, active: true, latitude: true, longitude: true, geofenceM: true, defaultHeadcount: true, requiredLicences: true } as const;
type SiteRow = Prisma.SiteGetPayload<{ select: typeof siteSelect }>;
const siteOut = (s: SiteRow) => ({
  id: s.id, object: "site", name: s.name, address: s.address, state: s.state, clientId: s.clientId, active: s.active,
  latitude: s.latitude, longitude: s.longitude, geofenceMetres: s.geofenceM, defaultHeadcount: s.defaultHeadcount, requiredLicences: s.requiredLicences,
});

export async function listSites(ctx: ApiContext) {
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const active = bool(ctx.url.searchParams.get("active"));
  const clientId = ctx.url.searchParams.get("clientId");
  const rows = await prisma.site.findMany({
    where: { companyId: ctx.companyId, ...(active === undefined ? {} : { active }), ...(clientId ? { clientId } : {}), ...afterId(page) },
    orderBy: { id: "asc" }, take: page.limit + 1, select: siteSelect,
  });
  return pageOf(rows, page.limit, (r) => [r.id], siteOut);
}

export async function getSite(ctx: ApiContext, id: string) {
  const s = await prisma.site.findFirst({ where: { id, companyId: ctx.companyId }, select: siteSelect });
  return s ? NextResponse.json({ data: siteOut(s) }) : notFound("Site");
}

// ---- Clients
const clientSelect = { id: true, name: true, abn: true, contactName: true, contactEmail: true, contactPhone: true, billingEmail: true, address: true, paymentTermsDays: true, active: true, externalContactId: true, createdAt: true } as const;
type ClientRow = Prisma.ClientGetPayload<{ select: typeof clientSelect }>;
const clientOut = (c: ClientRow) => ({
  id: c.id, object: "client", name: c.name, abn: c.abn, contactName: c.contactName, contactEmail: c.contactEmail, contactPhone: c.contactPhone,
  billingEmail: c.billingEmail, address: c.address, paymentTermsDays: c.paymentTermsDays, active: c.active, externalId: c.externalContactId, createdAt: iso(c.createdAt),
});

export async function listClients(ctx: ApiContext) {
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const active = bool(ctx.url.searchParams.get("active"));
  const rows = await prisma.client.findMany({
    where: { companyId: ctx.companyId, ...(active === undefined ? {} : { active }), ...afterId(page) },
    orderBy: { id: "asc" }, take: page.limit + 1, select: clientSelect,
  });
  return pageOf(rows, page.limit, (r) => [r.id], clientOut);
}

export async function getClient(ctx: ApiContext, id: string) {
  const c = await prisma.client.findFirst({ where: { id, companyId: ctx.companyId }, select: clientSelect });
  return c ? NextResponse.json({ data: clientOut(c) }) : notFound("Client");
}

// ---- Rosters
export async function listRosters(ctx: ApiContext) {
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const rows = await prisma.roster.findMany({ where: { companyId: ctx.companyId, ...afterId(page) }, orderBy: { id: "asc" }, take: page.limit + 1 });
  return pageOf(rows, page.limit, (r) => [r.id], (r) => ({ id: r.id, object: "roster", name: r.name, startDate: iso(r.startDate), endDate: iso(r.endDate), status: r.status, publishedAt: iso(r.publishedAt) }));
}

// ---- Shifts (ordered by start time, then id)
function timeRange(ctx: ApiContext, field: "startAt") {
  const from = isoDateParam(ctx.url, "from");
  const to = isoDateParam(ctx.url, "to");
  if (from === "invalid" || to === "invalid") return v1Error("invalid_request", "from and to must be ISO 8601 dates.", 400);
  return { [field]: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } };
}

function keysetByStart(page: { after: (string | number)[] | null }): Prisma.ShiftWhereInput {
  if (!page.after || page.after.length !== 2) return {};
  const [t, id] = page.after as [string, string];
  const at = new Date(t);
  return { OR: [{ startAt: { gt: at } }, { startAt: at, id: { gt: id } }] };
}

export async function listShifts(ctx: ApiContext) {
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const range = timeRange(ctx, "startAt");
  if (range instanceof NextResponse) return range;
  const sp = ctx.url.searchParams;
  const employeeId = sp.get("employeeId") ?? sp.get("guardId");
  const rows = await prisma.shift.findMany({
    where: {
      roster: { companyId: ctx.companyId }, ...range,
      ...(sp.get("siteId") ? { siteId: sp.get("siteId")! } : {}),
      ...(employeeId ? { guardId: employeeId } : {}),
      ...(sp.get("status") ? { status: sp.get("status")! } : {}),
      ...keysetByStart(page),
    },
    orderBy: [{ startAt: "asc" }, { id: "asc" }], take: page.limit + 1, select: shiftSelect,
  });
  return pageOf(rows, page.limit, (r) => [r.startAt.toISOString(), r.id], shiftOut);
}

export async function getShift(ctx: ApiContext, id: string) {
  const s = await prisma.shift.findFirst({ where: { id, roster: { companyId: ctx.companyId } }, select: shiftSelect });
  return s ? NextResponse.json({ data: shiftOut(s) }) : notFound("Shift");
}

// ---- Timesheets: approved shifts with worked hours
export async function listTimesheets(ctx: ApiContext) {
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const range = timeRange(ctx, "startAt");
  if (range instanceof NextResponse) return range;
  const sp = ctx.url.searchParams;
  const employeeId = sp.get("employeeId") ?? sp.get("guardId");
  const rows = await prisma.shift.findMany({
    where: {
      roster: { companyId: ctx.companyId }, tsStatus: "APPROVED", guardId: employeeId ? employeeId : { not: null }, ...range,
      ...(sp.get("siteId") ? { siteId: sp.get("siteId")! } : {}),
      ...keysetByStart(page),
    },
    orderBy: [{ startAt: "asc" }, { id: "asc" }], take: page.limit + 1,
    select: { ...shiftSelect, tsApprovedAt: true, tsApprovedBy: true, ...clientApprovalSelect },
  });
  return pageOf(rows, page.limit, (r) => [r.startAt.toISOString(), r.id], timesheetOut);
}

// ---- Invoices (issued ones; drafts are not part of the API)
const invoiceInclude = { lines: { select: { quantity: true, unitPrice: true } } } as const;

export async function listInvoices(ctx: ApiContext) {
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const sp = ctx.url.searchParams;
  const status = sp.get("status");
  if (status && !["SENT", "PAID", "VOID"].includes(status)) return v1Error("invalid_request", "status must be SENT, PAID or VOID.", 400);
  const rows = await prisma.invoice.findMany({
    where: { companyId: ctx.companyId, status: status ?? { not: "DRAFT" }, ...(sp.get("clientId") ? { clientId: sp.get("clientId")! } : {}), ...afterId(page) },
    orderBy: { id: "asc" }, take: page.limit + 1, include: invoiceInclude,
  });
  return pageOf(rows, page.limit, (r) => [r.id], invoiceOut);
}

export async function getInvoice(ctx: ApiContext, id: string) {
  const i = await prisma.invoice.findFirst({ where: { id, companyId: ctx.companyId, status: { not: "DRAFT" } }, include: invoiceInclude });
  return i ? NextResponse.json({ data: invoiceOut(i) }) : notFound("Invoice");
}

