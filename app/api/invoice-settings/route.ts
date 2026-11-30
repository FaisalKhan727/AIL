import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin, requireOwner } from "@/lib/api";
import { PROFILE_KEYS, TEMPLATE_COLUMNS, logoError, nextNumber, validAbn, type CompanyProfile } from "@/lib/billing";
import { INVOICE_NEXT_KEY, LOGO_KEY, QUOTE_NEXT_KEY, TEMPLATE_KEY, getDocSettings, putSetting } from "@/lib/server/documents";
import { emailConfigured } from "@/lib/email";

// Company details for tax invoices, the invoice and quote template, and
// numbering. Any admin can read them (they're printed on every invoice);
// only an owner can change them.

async function lastNumbers(companyId: string) {
  const [inv, q] = await Promise.all([
    prisma.invoice.findFirst({ where: { companyId }, orderBy: { number: "desc" }, select: { number: true } }),
    prisma.quote.findFirst({ where: { companyId }, orderBy: { number: "desc" }, select: { number: true } }),
  ]);
  return { invoice: inv?.number ?? null, quote: q?.number ?? null };
}

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const [s, last] = await Promise.all([getDocSettings(auth.companyId), lastNumbers(auth.companyId)]);
  return NextResponse.json({
    profile: s.profile,
    template: s.template,
    logo: s.logo,
    invoiceNext: nextNumber(last.invoice, s.invoiceNext),
    quoteNext: nextNumber(last.quote, s.quoteNext),
    lastInvoice: last.invoice,
    lastQuote: last.quote,
    canEdit: auth.role === "OWNER",
    emailConfigured: emailConfigured(),
  });
}

const text = (max: number) => z.string().trim().max(max);
const profileSchema = z.object({
  tradingName: text(120),
  legalName: text(160),
  abn: text(20).refine((v) => !v || validAbn(v), "That ABN isn't valid (11 digits with a correct check digit)."),
  address: text(300),
  phone: text(40),
  email: z.union([z.literal(""), z.string().trim().email().max(200)]),
  accountName: text(120),
  bsb: text(10).refine((v) => !v || /^\d{3}-?\d{3}$/.test(v), "BSB is six digits, e.g. 062-000."),
  accountNumber: text(20).refine((v) => !v || /^\d{4,10}$/.test(v.replace(/\s/g, "")), "Account number is 4 to 10 digits."),
  payId: text(200),
}).partial();

const templateSchema = z.object({
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Accent colour must be a hex colour like #1e293b"),
  columns: z.object(Object.fromEntries(TEMPLATE_COLUMNS.map((c) => [c, z.boolean()])) as Record<(typeof TEMPLATE_COLUMNS)[number], z.ZodBoolean>),
  headerText: text(500),
  footerText: text(1000),
  paymentTermsText: text(500),
  invoicePrefix: z.string().regex(/^[A-Za-z0-9]{0,8}$/, "Prefix: up to 8 letters or digits"),
  quotePrefix: z.string().regex(/^[A-Za-z0-9]{0,8}$/, "Prefix: up to 8 letters or digits"),
  quoteTerms: text(3000),
  nightStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Night start must be HH:mm"),
  nightEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Night end must be HH:mm"),
}).partial();

const schema = z.object({
  profile: profileSchema.optional(),
  template: templateSchema.optional(),
  logo: z.string().max(300_000).nullable().optional(),
  invoiceNext: z.number().int().min(1).max(99_999_999).optional(),
  quoteNext: z.number().int().min(1).max(99_999_999).optional(),
});

export async function PUT(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  if (d.logo) {
    const err = logoError(d.logo);
    if (err) return jsonError(err, 400);
  }
  const last = await lastNumbers(auth.companyId);
  if (d.invoiceNext !== undefined && last.invoice !== null && d.invoiceNext <= last.invoice) return jsonError(`The next invoice number must be above ${last.invoice}, the last one used.`, 400);
  if (d.quoteNext !== undefined && last.quote !== null && d.quoteNext <= last.quote) return jsonError(`The next quote number must be above ${last.quote}, the last one used.`, 400);
  if (d.profile?.tradingName !== undefined && !d.profile.tradingName) return jsonError("Trading name can't be empty.", 400);

  const current = await getDocSettings(auth.companyId);
  await prisma.$transaction(async (tx) => {
    if (d.profile) {
      for (const [k, v] of Object.entries(d.profile) as [keyof CompanyProfile, string][]) {
        const value = k === "abn" ? v.replace(/\s/g, "") : k === "bsb" ? (v ? `${v.replace("-", "").slice(0, 3)}-${v.replace("-", "").slice(3)}` : "") : v;
        await putSetting(tx, auth.companyId, PROFILE_KEYS[k], value);
      }
    }
    if (d.template) await putSetting(tx, auth.companyId, TEMPLATE_KEY, JSON.stringify({ ...current.template, ...d.template, columns: { ...current.template.columns, ...d.template.columns } }));
    if (d.logo !== undefined) {
      if (d.logo) await putSetting(tx, auth.companyId, LOGO_KEY, d.logo);
      else await tx.setting.deleteMany({ where: { companyId: auth.companyId, key: LOGO_KEY } });
    }
    if (d.invoiceNext !== undefined) await putSetting(tx, auth.companyId, INVOICE_NEXT_KEY, String(d.invoiceNext));
    if (d.quoteNext !== undefined) await putSetting(tx, auth.companyId, QUOTE_NEXT_KEY, String(d.quoteNext));
  });
  return NextResponse.json({ ok: true });
}
