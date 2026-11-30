// Company profile, invoice template and numbering (Setting rows), and the
// mapping from invoices and quotes to the shared document renderer.
import type { Prisma } from "@prisma/client";
import { randomBytes } from "crypto";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { APP_TZ } from "@/lib/date";
import {
  DEFAULT_TEMPLATE, PROFILE_KEYS, docLabel, nextNumber, normaliseTemplate, quoteDisplayStatus, quoteTotals,
  type CompanyProfile, type InvoiceTemplate,
} from "@/lib/billing";
import type { DocData } from "@/components/invoicing/document";
import type { serialiseInvoice } from "@/lib/server/invoices";

export const TEMPLATE_KEY = "invoice_settings";
export const LOGO_KEY = "invoice_logo";
export const INVOICE_NEXT_KEY = "invoice_next_number";
export const QUOTE_NEXT_KEY = "quote_next_number";

export interface DocSettings {
  template: InvoiceTemplate;
  logo: string | null;
  profile: CompanyProfile;
  invoiceNext: number | null;
  quoteNext: number | null;
  tz: string;
}

export async function getDocSettings(companyId: string): Promise<DocSettings> {
  const keys = [TEMPLATE_KEY, LOGO_KEY, INVOICE_NEXT_KEY, QUOTE_NEXT_KEY, "timezone", ...Object.values(PROFILE_KEYS)];
  const rows = await prisma.setting.findMany({ where: { companyId, key: { in: keys } } });
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  let raw: unknown = {};
  try { raw = v[TEMPLATE_KEY] ? JSON.parse(v[TEMPLATE_KEY]) : {}; } catch { /* defaults */ }
  const profile = Object.fromEntries(Object.entries(PROFILE_KEYS).map(([k, key]) => [k, v[key] ?? ""])) as unknown as CompanyProfile;
  if (!profile.tradingName) profile.tradingName = process.env.COMPANY_NAME || "";
  const int = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : null);
  return {
    template: v[TEMPLATE_KEY] ? normaliseTemplate(raw) : DEFAULT_TEMPLATE,
    logo: v[LOGO_KEY] || null,
    profile,
    invoiceNext: int(v[INVOICE_NEXT_KEY]),
    quoteNext: int(v[QUOTE_NEXT_KEY]),
    tz: v.timezone || APP_TZ,
  };
}

export async function putSetting(tx: Prisma.TransactionClient, companyId: string, key: string, value: string) {
  await tx.setting.upsert({ where: { companyId_key: { companyId, key } }, update: { value }, create: { companyId, key, value } });
}

/** Next invoice number for a company, honouring a configured "next number". */
export async function allocateInvoiceNumber(tx: Prisma.TransactionClient, companyId: string): Promise<number> {
  const [last, setting] = await Promise.all([
    tx.invoice.findFirst({ where: { companyId }, orderBy: { number: "desc" }, select: { number: true } }),
    tx.setting.findUnique({ where: { companyId_key: { companyId, key: INVOICE_NEXT_KEY } } }),
  ]);
  return nextNumber(last?.number, setting && /^\d+$/.test(setting.value) ? Number(setting.value) : null, 1000);
}

export async function allocateQuoteNumber(tx: Prisma.TransactionClient, companyId: string): Promise<number> {
  const [last, setting] = await Promise.all([
    tx.quote.findFirst({ where: { companyId }, orderBy: { number: "desc" }, select: { number: true } }),
    tx.setting.findUnique({ where: { companyId_key: { companyId, key: QUOTE_NEXT_KEY } } }),
  ]);
  return nextNumber(last?.number, setting && /^\d+$/.test(setting.value) ? Number(setting.value) : null, 1000);
}

/** 32 bytes of randomness, URL-safe: the credential behind a public link. */
export const newPublicToken = () => randomBytes(32).toString("base64url");

export function publicBase(req?: Request): string {
  const env = (process.env.PUBLIC_BASE_URL || process.env.NEXTAUTH_URL || "").replace(/\/+$/, "");
  if (env) return env;
  return req ? new URL(req.url).origin : "";
}

const ymd = (d: Date | null | undefined, tz: string) => (d ? formatInTimeZone(d, tz, "yyyy-MM-dd") : null);

export function invoiceDoc(inv: ReturnType<typeof serialiseInvoice>, tz: string): DocData {
  return {
    kind: "invoice",
    number: inv.label,
    status: inv.status,
    issueDate: ymd(inv.issuedAt, tz),
    dueDate: ymd(inv.dueAt, tz),
    dueNote: `within ${inv.client.paymentTermsDays} days of the issue date`,
    periodStart: inv.periodStart.toISOString().slice(0, 10),
    periodEnd: inv.periodEnd.toISOString().slice(0, 10),
    billTo: { name: inv.client.name, abn: inv.client.abn, address: inv.client.address, contact: inv.client.contactName, email: inv.client.billingEmail || inv.client.contactEmail },
    lines: inv.lines.map((l) => ({
      id: l.id, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, amount: l.amount,
      serviceDate: l.serviceDate ? l.serviceDate.toISOString().slice(0, 10) : null, siteName: l.siteName, guardName: l.guardName, startTime: l.startTime, endTime: l.endTime, rateType: l.rateType,
    })),
    gstRate: inv.gstRate,
    subtotal: inv.subtotal,
    gst: inv.gst,
    total: inv.total,
    amountPaid: inv.amountPaid,
    balance: inv.balance,
    notes: inv.notes,
  };
}

export const quoteInclude = { client: true, lines: { orderBy: { position: "asc" } } } satisfies Prisma.QuoteInclude;
export type QuoteRow = Prisma.QuoteGetPayload<{ include: typeof quoteInclude }>;

export function serialiseQuote(q: QuoteRow, tz: string) {
  const lines = q.lines.map((l) => ({ ...l, quantity: Number(l.quantity), rate: Number(l.rate), amount: Math.round(Number(l.quantity) * Number(l.rate) * 100) / 100 }));
  const gstRate = Number(q.gstRate);
  const weeklyHours = q.weeklyHours === null ? null : Number(q.weeklyHours);
  const totals = quoteTotals(lines, gstRate, weeklyHours);
  const today = formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
  return {
    ...q,
    gstRate,
    weeklyHours,
    lines,
    ...totals,
    label: docLabel(q.prefix, q.number),
    displayStatus: quoteDisplayStatus(q, today),
    recipientName: q.client?.name ?? q.prospectName ?? "",
    recipientEmail: q.client ? q.client.billingEmail || q.client.contactEmail : q.prospectEmail,
  };
}

export function quoteDoc(q: ReturnType<typeof serialiseQuote>, tz: string): DocData {
  return {
    kind: "quote",
    number: q.label,
    status: q.displayStatus,
    issueDate: ymd(q.sentAt ?? q.createdAt, tz),
    validUntil: q.validUntil.toISOString().slice(0, 10),
    billTo: q.client
      ? { name: q.client.name, abn: q.client.abn, address: q.client.address, contact: q.client.contactName, email: q.client.billingEmail || q.client.contactEmail }
      : { name: q.prospectName ?? "", abn: q.prospectAbn, address: q.prospectAddress, contact: q.prospectContact, email: q.prospectEmail },
    siteName: q.siteName,
    description: q.description,
    lines: q.lines.map((l) => ({ id: l.id, description: l.description, quantity: l.quantity, unitPrice: l.rate, amount: l.amount, unit: l.unit })),
    gstRate: q.gstRate,
    subtotal: q.subtotal,
    gst: q.gst,
    total: q.total,
    weekly: q.weekly,
    notes: q.notes,
    terms: q.terms,
    acceptedName: q.acceptedName,
    acceptedAt: q.acceptedAt ? q.acceptedAt.toISOString() : null,
  };
}
