// Outbound email. Every attempt is kept in EmailLog with its link, so the
// office can see what was sent and copy the link if delivery isn't set up.
//
// Delivery needs a provider: set RESEND_API_KEY and EMAIL_FROM (a sender on
// a domain verified with Resend). Without them nothing leaves the server and
// the log row is marked NOT_CONFIGURED, the way SMS_MODE=mock does for texts.
import { prisma } from "@/lib/prisma";

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export interface EmailInput {
  companyId: string;
  to: string;
  subject: string;
  text: string;
  link?: string;
  replyTo?: string;
  invoiceId?: string;
  quoteId?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function sendEmail(e: EmailInput) {
  const base = { companyId: e.companyId, toEmail: e.to, subject: e.subject, body: e.text, link: e.link ?? null, invoiceId: e.invoiceId ?? null, quoteId: e.quoteId ?? null };
  if (!emailConfigured()) {
    return prisma.emailLog.create({ data: { ...base, status: "NOT_CONFIGURED", error: "No email provider is configured (RESEND_API_KEY, EMAIL_FROM)." } });
  }
  try {
    const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">${esc(e.text).replace(/\n/g, "<br>")}${e.link ? `<p><a href="${esc(e.link)}">${esc(e.link)}</a></p>` : ""}</div>`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [e.to], subject: e.subject, text: e.link ? `${e.text}\n\n${e.link}` : e.text, html, ...(e.replyTo ? { reply_to: e.replyTo } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
    return prisma.emailLog.create({ data: { ...base, status: "SENT", provider: "RESEND", providerId: body.id ?? null } });
  } catch (err) {
    return prisma.emailLog.create({ data: { ...base, status: "FAILED", provider: "RESEND", error: (err instanceof Error ? err.message : String(err)).slice(0, 500) } });
  }
}
