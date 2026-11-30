import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { money } from "@/lib/ops";
import { ratesFromQuote } from "@/lib/billing";
import { emailConfigured, sendEmail } from "@/lib/email";
import { getDocSettings, publicBase, quoteDoc, quoteInclude, serialiseQuote } from "@/lib/server/documents";
import { quoteColumns, quoteLineRows, quoteSchema } from "@/lib/server/quotes";
import { zOptStr } from "@/lib/server/crud";

const load = (id: string, companyId: string) => prisma.quote.findFirst({ where: { id, companyId }, include: quoteInclude });

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = await load(params.id, auth.companyId);
  if (!q) return jsonError("not found", 404);
  const [settings, emails, site] = await Promise.all([
    getDocSettings(auth.companyId),
    prisma.emailLog.findMany({ where: { companyId: auth.companyId, quoteId: q.id }, orderBy: { createdAt: "desc" }, take: 20 }),
    q.convertedSiteId ? prisma.site.findFirst({ where: { id: q.convertedSiteId, companyId: auth.companyId }, select: { id: true, name: true } }) : null,
  ]);
  const s = serialiseQuote(q, settings.tz);
  return NextResponse.json({
    ...s,
    doc: quoteDoc(s, settings.tz),
    template: settings.template,
    profile: settings.profile,
    logo: settings.logo,
    publicUrl: `${publicBase(req)}/q/${q.publicToken}`,
    emailConfigured: emailConfigured(),
    emails,
    convertedSite: site,
  });
}

/** Edit a draft. Sent quotes are fixed: the client may already have read them. */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = await load(params.id, auth.companyId);
  if (!q) return jsonError("not found", 404);
  if (q.status !== "DRAFT") return jsonError("Only a draft quote can be edited.", 409);
  const parsed = quoteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  if (d.clientId && !(await prisma.client.findFirst({ where: { id: d.clientId, companyId: auth.companyId }, select: { id: true } }))) return jsonError("client not found", 404);
  await prisma.$transaction([
    prisma.quoteLine.deleteMany({ where: { quoteId: q.id } }),
    prisma.quote.update({ where: { id: q.id }, data: { ...quoteColumns(d), lines: { create: quoteLineRows(d.lines) } } }),
  ]);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = await load(params.id, auth.companyId);
  if (!q) return jsonError("not found", 404);
  if (q.status !== "DRAFT") return jsonError("Only a draft quote can be deleted.", 409);
  await prisma.quote.delete({ where: { id: q.id } });
  return NextResponse.json({ ok: true });
}

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send"), email: z.boolean().default(true), to: z.string().trim().email().max(200).optional() }),
  z.object({ action: z.literal("convert"), siteId: z.string().min(1).optional(), siteName: zOptStr(160), siteAddress: zOptStr(300) }),
]);

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = actionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const q = await load(params.id, auth.companyId);
  if (!q) return jsonError("not found", 404);
  const settings = await getDocSettings(auth.companyId);
  const s = serialiseQuote(q, settings.tz);
  const a = parsed.data;

  if (a.action === "send") {
    if (s.displayStatus === "EXPIRED") return jsonError("This quote's valid-until date has passed. Duplicate it with a new date.", 409);
    if (q.status !== "DRAFT" && q.status !== "SENT") return jsonError("This quote has already been answered.", 409);
    await prisma.quote.update({ where: { id: q.id }, data: { status: "SENT", sentAt: q.sentAt ?? new Date() } });
    const link = `${publicBase(req)}/q/${q.publicToken}`;
    let email: { status: string; to: string } | undefined;
    if (a.email) {
      const to = a.to || s.recipientEmail;
      if (!to) return jsonError("The quote is marked sent, but there's no email address for this client. Copy the link and send it yourself, or type an address.", 400);
      const from = settings.profile.legalName || settings.profile.tradingName || "us";
      const row = await sendEmail({
        companyId: auth.companyId,
        to,
        subject: `Quotation ${s.label} from ${from}`,
        text: `Hello${q.client?.contactName || q.prospectContact ? ` ${q.client?.contactName || q.prospectContact}` : ""},\n\nThank you for the opportunity to quote${q.siteName ? ` for ${q.siteName}` : ""}. Quotation ${s.label} comes to ${money(s.total)} (inc GST) and is valid until ${formatInTimeZone(q.validUntil, "UTC", "dd/MM/yyyy")}.\n\nYou can read it, and accept or decline it, at the link below.\n\nKind regards,\n${from}`,
        link,
        replyTo: settings.profile.email || undefined,
        quoteId: q.id,
      });
      email = { status: row.status, to };
    }
    return NextResponse.json({ ok: true, link, email });
  }

  // Convert an accepted quote: create the client from the prospect if need
  // be, and set the location's bill rates from the quote's hourly lines.
  if (q.status !== "ACCEPTED") return jsonError("Only an accepted quote can be converted.", 409);
  if (q.convertedAt) return jsonError("This quote has already been converted.", 409);
  const rates = ratesFromQuote(s.lines);
  const data = {
    ...(rates.ORDINARY !== undefined ? { billRate: rates.ORDINARY } : {}),
    ...(rates.SATURDAY !== undefined ? { billRateSat: rates.SATURDAY } : {}),
    ...(rates.SUNDAY !== undefined ? { billRateSun: rates.SUNDAY } : {}),
    ...(rates.PUBLIC_HOLIDAY !== undefined ? { billRatePh: rates.PUBLIC_HOLIDAY } : {}),
    ...(rates.NIGHT !== undefined ? { billRateNight: rates.NIGHT } : {}),
  };
  try {
    const out = await prisma.$transaction(async (tx) => {
      const clientId = q.clientId ?? (await tx.client.create({
        data: {
          companyId: auth.companyId,
          name: q.prospectName || "New client",
          abn: q.prospectAbn,
          contactName: q.prospectContact,
          contactEmail: q.prospectEmail,
          billingEmail: q.prospectEmail,
          address: q.prospectAddress,
        },
      })).id;
      let siteId: string;
      if (a.siteId) {
        const site = await tx.site.findFirst({ where: { id: a.siteId, companyId: auth.companyId } });
        if (!site) throw new Error("That location wasn't found.");
        if (site.clientId && site.clientId !== clientId) throw new Error("That location belongs to another client.");
        await tx.site.update({ where: { id: site.id }, data: { ...data, clientId } });
        siteId = site.id;
      } else {
        const site = await tx.site.create({
          data: { companyId: auth.companyId, clientId, name: a.siteName || q.siteName || `${q.client?.name ?? q.prospectName ?? "Client"} site`, address: a.siteAddress || q.prospectAddress || "", ...data },
        });
        siteId = site.id;
      }
      const claimed = await tx.quote.updateMany({ where: { id: q.id, status: "ACCEPTED", convertedAt: null }, data: { clientId, convertedAt: new Date(), convertedSiteId: siteId } });
      if (claimed.count !== 1) throw new Error("This quote has already been converted.");
      return { clientId, siteId };
    });
    return NextResponse.json({ ok: true, ...out, ratesSet: Object.keys(data).length, missingBase: rates.ORDINARY === undefined });
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Could not convert the quote", 409);
  }
}
