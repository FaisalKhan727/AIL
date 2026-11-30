import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { money } from "@/lib/ops";
import { invoiceInclude, serialiseInvoice } from "@/lib/server/invoices";
import { trySms } from "@/lib/server/ops";
import { getDocSettings, invoiceDoc, newPublicToken, publicBase } from "@/lib/server/documents";
import { emailConfigured, sendEmail } from "@/lib/email";
import { profileGaps } from "@/lib/billing";
import { auditAdmin } from "@/lib/server/audit";
import { emitInvoiceIssued } from "@/lib/server/platform-events";

async function load(id: string, companyId: string) {
  return prisma.invoice.findFirst({ where: { id, companyId }, include: invoiceInclude });
}

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const inv = await load(params.id, auth.companyId);
  if (!inv) return jsonError("not found", 404);
  const [settings, emails] = await Promise.all([
    getDocSettings(auth.companyId),
    prisma.emailLog.findMany({ where: { companyId: auth.companyId, invoiceId: inv.id }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const s = serialiseInvoice(inv);
  return NextResponse.json({
    ...s,
    companyName: settings.profile.tradingName,
    doc: invoiceDoc(s, settings.tz),
    template: settings.template,
    profile: settings.profile,
    logo: settings.logo,
    profileGaps: profileGaps(settings.profile),
    publicUrl: inv.publicToken ? `${publicBase(req)}/i/${inv.publicToken}` : null,
    emailConfigured: emailConfigured(),
    emails,
  });
}

const schema = z.object({
  action: z.enum(["send", "email", "paid", "void", "remind"]),
  sms: z.boolean().optional(),
  /** Email the client a link to the invoice; `to` overrides the billing email. */
  email: z.boolean().optional(),
  to: z.string().trim().email().max(200).optional(),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const inv = await load(params.id, auth.companyId);
  if (!inv) return jsonError("not found", 404);
  const s = serialiseInvoice(inv);
  const label = s.label;
  const now = new Date();
  let smsSent: boolean | undefined;
  let email: { status: string; link: string | null; to: string } | undefined;
  const phone = inv.client.contactPhone;
  const settings = await getDocSettings(auth.companyId);
  const due = (d: Date) => formatInTimeZone(d, settings.tz, "dd/MM/yyyy");

  const emailInvoice = async (token: string, dueAt: Date | null) => {
    const to = parsed.data.to || inv.client.billingEmail || inv.client.contactEmail;
    if (!to) throw new Error("This client has no billing or contact email. Add one, or type an address.");
    const link = `${publicBase(req)}/i/${token}`;
    const from = settings.profile.legalName || settings.profile.tradingName || "us";
    const row = await sendEmail({
      companyId: auth.companyId,
      to,
      subject: `Tax invoice ${label} from ${from}`,
      text: `Hello${inv.client.contactName ? ` ${inv.client.contactName}` : ""},\n\nPlease find tax invoice ${label} for ${money(s.total)} (inc GST)${dueAt ? `, due ${due(dueAt)}` : ""}. You can view and print it at the link below.\n\nThank you,\n${from}`,
      link,
      replyTo: settings.profile.email || undefined,
      invoiceId: inv.id,
    });
    email = { status: row.status, link, to };
  };

  switch (parsed.data.action) {
    case "send": {
      if (inv.status !== "DRAFT") return jsonError("Only a draft can be sent.", 409);
      const gaps = profileGaps(settings.profile);
      if (gaps.length) return jsonError(`A tax invoice needs your ${gaps.join(" and ")}. An owner can add them under Invoicing → Template and company details.`, 400);
      const dueAt = new Date(now.getTime() + inv.client.paymentTermsDays * 86_400_000);
      const token = inv.publicToken ?? newPublicToken();
      await prisma.invoice.update({ where: { id: inv.id }, data: { status: "SENT", issuedAt: now, dueAt, publicToken: token } });
      await auditAdmin(auth, "invoice.issued", { targetType: "INVOICE", targetId: inv.id, summary: `Issued ${label} to ${inv.client.name} for ${money(s.total)}`, meta: { total: s.total } });
      await emitInvoiceIssued(auth.companyId, inv.id);
      if (parsed.data.sms && phone) smsSent = await trySms(phone, `Invoice ${label} for ${money(s.total)} has been issued. Due ${due(dueAt)}.`);
      if (parsed.data.email) {
        try { await emailInvoice(token, dueAt); } catch (e) { return jsonError(`${label} was issued, but: ${(e as Error).message}`, 400); }
      }
      break;
    }
    case "email": {
      if (inv.status !== "SENT" && inv.status !== "PAID") return jsonError("Issue the invoice before emailing it.", 409);
      const token = inv.publicToken ?? newPublicToken();
      if (!inv.publicToken) await prisma.invoice.update({ where: { id: inv.id }, data: { publicToken: token } });
      try { await emailInvoice(token, inv.dueAt); } catch (e) { return jsonError((e as Error).message, 400); }
      break;
    }
    case "remind":
      if (inv.status !== "SENT" || !inv.dueAt) return jsonError("Only sent invoices can be chased.", 409);
      if (!phone) return jsonError("This client has no contact phone to text.", 400);
      smsSent = await trySms(phone, `Reminder: invoice ${label} for ${money(s.total)} was due ${due(inv.dueAt)}. Please arrange payment.`);
      if (!smsSent) return jsonError("The SMS could not be sent.", 502);
      break;
    case "paid":
      // Records a payment for whatever is still owing.
      if (inv.status !== "SENT") return jsonError("Only a sent invoice can be marked paid.", 409);
      await prisma.$transaction([
        ...(s.balance > 0 ? [prisma.payment.create({ data: { invoiceId: inv.id, amount: s.balance, paidOn: now } })] : []),
        prisma.invoice.update({ where: { id: inv.id }, data: { status: "PAID", paidAt: now } }),
      ]);
      break;
    case "void":
      if (inv.status === "PAID") return jsonError("A paid invoice can't be voided.", 409);
      if (s.amountPaid > 0) return jsonError("This invoice has payments recorded. Remove them before voiding it.", 409);
      // Voiding releases its patrol jobs and timesheets so they can be billed
      // again, and turns off the client's view link.
      await prisma.$transaction([
        prisma.invoice.update({ where: { id: inv.id }, data: { status: "VOID", publicToken: null } }),
        prisma.patrolJob.updateMany({ where: { invoiceId: inv.id }, data: { invoiceId: null } }),
        prisma.shift.updateMany({ where: { invoiceId: inv.id }, data: { invoiceId: null } }),
      ]);
      await auditAdmin(auth, "invoice.voided", { targetType: "INVOICE", targetId: inv.id, summary: `Voided ${label} (${inv.client.name}, ${money(s.total)})`, meta: { previousStatus: inv.status } });
      break;
  }
  return NextResponse.json({ ok: true, smsSent, email });
}
