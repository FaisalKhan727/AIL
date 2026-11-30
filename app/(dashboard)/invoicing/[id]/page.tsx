"use client";
import * as React from "react";
import { todayLocal } from "@/lib/date";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { ArrowLeft, Copy, Mail, Printer, Send, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import type { CompanyProfile, InvoiceTemplate } from "@/lib/billing";
import { DocumentView, type DocData } from "@/components/invoicing/document";
import { EmailList, type EmailRow } from "@/components/invoicing/email-list";
import { Panel, Pill, StatusPill, auDate, useAct } from "@/components/ops/kit";

interface Invoice {
  id: string; number: number; label: string; status: string; displayStatus: string; periodStart: string; periodEnd: string; issuedAt: string | null; dueAt: string | null; paidAt: string | null;
  gstRate: number; notes: string | null; subtotal: number; gst: number; total: number; companyName: string;
  client: { name: string; abn: string | null; contactName: string | null; contactPhone: string | null; billingEmail: string | null; contactEmail: string | null; paymentTermsDays: number };
  lines: { id: string; description: string; quantity: number; unitPrice: number; amount: number }[];
  payments: { id: string; amount: number; paidOn: string; method: string; reference: string | null; source: string }[];
  amountPaid: number; balance: number; externalId: string | null; externalProvider: string | null; syncedAt: string | null;
  doc: DocData; template: InvoiceTemplate; profile: CompanyProfile; logo: string | null; profileGaps: string[];
  publicUrl: string | null; emailConfigured: boolean; emails: EmailRow[];
}
const METHOD: Record<string, string> = { BANK_TRANSFER: "Bank transfer", CARD: "Card", CHEQUE: "Cheque", CASH: "Cash", OTHER: "Other" };

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const act = useAct();
  const { data: inv, isLoading } = useQuery<Invoice>({ queryKey: ["invoice", id], queryFn: () => api(`/api/invoices/${id}`) });
  const [sms, setSms] = React.useState(false);
  const [email, setEmail] = React.useState(true);
  const { data: integ } = useQuery<{ xero: { connected: boolean } }>({ queryKey: ["integrations"], queryFn: () => api(`/api/integrations`) });
  const [pay, setPay] = React.useState({ amount: "", paidOn: todayLocal(), method: "BANK_TRANSFER", reference: "" });
  const reload = () => Promise.all([qc.invalidateQueries({ queryKey: ["invoice", id] }), qc.invalidateQueries({ queryKey: ["invoices"] })]);
  const recordPayment = (e: React.FormEvent) => {
    e.preventDefault();
    return act(async () => {
      await api(`/api/invoices/${id}/payments`, { method: "POST", body: JSON.stringify({ ...pay, amount: Number(pay.amount), reference: pay.reference || undefined }) });
      setPay((p) => ({ ...p, amount: "", reference: "" }));
      await reload();
    }, "Payment recorded");
  };

  const run = (action: string, ok: string, extra: Record<string, unknown> = {}) =>
    act(async () => {
      const r = await api<{ smsSent?: boolean; email?: { status: string } }>(`/api/invoices/${id}`, { method: "POST", body: JSON.stringify({ action, ...extra }) });
      await Promise.all([qc.invalidateQueries({ queryKey: ["invoice", id] }), qc.invalidateQueries({ queryKey: ["invoices"] })]);
      if (extra.sms && r.smsSent === false) throw new Error("Invoice issued, but the SMS to the client failed.");
      if (r.email?.status === "FAILED") throw new Error("The email could not be delivered. See Sent to the client.");
    }, ok);

  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (!inv) return <p className="text-muted-foreground">Invoice not found.</p>;
  const label = inv.label;
  const to = inv.client.billingEmail;

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm"><Link href="/invoicing"><ArrowLeft className="h-4 w-4" /> Invoices</Link></Button>
        <StatusPill status={inv.displayStatus} />
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {inv.status === "DRAFT" && (
            <>
              <label className="flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> Email {to ?? "the client"}</label>
              {inv.client.contactPhone && <label className="flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} /> Text the client</label>}
              <Button disabled={inv.profileGaps.length > 0} onClick={() => run("send", `${label} issued`, { sms, email: email && Boolean(to || inv.client.contactEmail) })}>Issue invoice</Button>
            </>
          )}
          {inv.status === "SENT" && (
            <>
              {(to || inv.client.contactEmail) && <Button variant="outline" onClick={() => run("email", "Email recorded")}><Mail className="h-4 w-4" /> Email again</Button>}
              {inv.client.contactPhone && <Button variant="outline" onClick={() => run("remind", "Reminder sent")}>Send SMS reminder</Button>}
              <Button onClick={() => run("paid", `${label} marked paid`)}>Paid in full</Button>
            </>
          )}
          {(inv.status === "SENT" || inv.status === "PAID") && !inv.externalId && (
            <Button variant="outline" disabled={!integ?.xero.connected} title={integ?.xero.connected ? undefined : "Connect Xero in Integrations"}
              onClick={() => act(async () => {
                const r = await api<{ results: { ok: boolean; message: string }[] }>(`/api/integrations/xero`, { method: "POST", body: JSON.stringify({ action: "invoices", ids: [id] }) });
                await reload();
                if (!r.results[0]?.ok) throw new Error(r.results[0]?.message || "Xero didn't accept the invoice");
              }, `${label} sent to Xero`)}>
              <Send className="h-4 w-4" /> Send to Xero
            </Button>
          )}
          {inv.externalId && <Pill tone="blue">In {inv.externalProvider === "XERO" ? "Xero" : inv.externalProvider}</Pill>}
          {(inv.status === "DRAFT" || inv.status === "SENT") && (
            <Button variant="outline" className="text-destructive" onClick={() => { if (confirm(`Void ${label}? Its timesheets and patrol runs become billable again.`)) run("void", `${label} voided`); }}>Void</Button>
          )}
          <Button asChild variant="outline"><a href={`/print/invoices/${id}?print=1`} target="_blank" rel="noopener"><Printer className="h-4 w-4" /> Print / PDF</a></Button>
        </span>
      </div>

      {inv.profileGaps.length > 0 && inv.status === "DRAFT" && (
        <p className="notice-warn mx-auto mb-3 max-w-[210mm] rounded-md border px-3 py-2 text-xs">
          A tax invoice needs your {inv.profileGaps.join(" and ")} before it can be issued. <Link href="/invoicing/template" className="underline">Add company details</Link>.
        </p>
      )}
      <div className="mx-auto max-w-[210mm] overflow-x-auto rounded-md border shadow-sm">
        <DocumentView doc={inv.doc} template={inv.template} profile={inv.profile} logo={inv.logo} />
      </div>

      {(inv.publicUrl || inv.emails.length > 0) && (
        <Panel title="Sent to the client" className="no-print mx-auto mt-4 max-w-[210mm]">
          {inv.publicUrl && (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Client link</span>
              <Input readOnly value={inv.publicUrl} className="max-w-md flex-1 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} aria-label="Client link" />
              <Button size="sm" variant="outline" onClick={() => act(() => navigator.clipboard.writeText(inv.publicUrl!), "Link copied")}><Copy className="h-3.5 w-3.5" /> Copy</Button>
            </div>
          )}
          {!inv.emailConfigured && (
            <p className="notice-warn mb-3 rounded-md border px-3 py-2 text-xs">Email delivery isn&apos;t set up: emails are recorded here but not sent. Copy the link and send it yourself, or configure an email provider (RESEND_API_KEY and EMAIL_FROM).</p>
          )}
          <EmailList emails={inv.emails} />
        </Panel>
      )}

      {(inv.status === "SENT" || inv.payments.length > 0) && (
        <Panel title={`Payments · ${money(inv.amountPaid)} received, ${money(inv.balance)} owing`} className="no-print mx-auto mt-4 max-w-[210mm]">
          {inv.payments.length > 0 && (
            <table className="mb-4 w-full text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground"><tr><th className="py-1">Date</th><th className="py-1">Method</th><th className="py-1">Reference</th><th className="py-1 text-right">Amount</th><th /></tr></thead>
              <tbody>
                {inv.payments.map((p) => (
                  <tr key={p.id} className="border-t">
                    <td className="num py-1.5">{auDate(p.paidOn)}</td>
                    <td className="py-1.5">{METHOD[p.method] ?? p.method}{p.source === "XERO" && <Pill tone="blue" className="ml-2">From Xero</Pill>}</td>
                    <td className="py-1.5 text-muted-foreground">{p.reference ?? "—"}</td>
                    <td className="num py-1.5 text-right">{money(p.amount)}</td>
                    <td className="py-1.5 text-right">{p.source === "MANUAL" && (
                      <Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label="Remove payment" onClick={() => act(async () => { await api(`/api/invoices/${id}/payments?paymentId=${p.id}`, { method: "DELETE" }); await reload(); }, "Payment removed")}><Trash2 className="h-3.5 w-3.5" /></Button>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {inv.status === "SENT" && inv.externalId && (
            <p className="text-sm text-muted-foreground">This invoice is in Xero. Record payments there; they come across when you press “Bring payments across” in Integrations.</p>
          )}
          {inv.status === "SENT" && !inv.externalId && (
            <form onSubmit={recordPayment} className="grid grid-cols-2 gap-3 sm:grid-cols-[8rem_10rem_10rem_1fr_auto] sm:items-end">
              <div className="space-y-1"><Label htmlFor="p-amt">Amount</Label><Input id="p-amt" type="number" step="0.01" min="0.01" max={inv.balance} required value={pay.amount} placeholder={inv.balance.toFixed(2)} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="p-date">Received</Label><Input id="p-date" type="date" required value={pay.paidOn} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="p-m">Method</Label><Select id="p-m" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{Object.entries(METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
              <div className="space-y-1"><Label htmlFor="p-ref">Reference</Label><Input id="p-ref" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="Bank reference" /></div>
              <Button type="submit">Record payment</Button>
            </form>
          )}
        </Panel>
      )}
    </>
  );
}
