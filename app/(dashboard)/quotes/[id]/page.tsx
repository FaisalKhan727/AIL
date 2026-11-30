"use client";
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Copy, Pencil, Printer, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { RATE_LABEL, ratesFromQuote, type CompanyProfile, type InvoiceTemplate, type RateType } from "@/lib/billing";
import { money } from "@/lib/ops";
import { DocumentView, type DocData } from "@/components/invoicing/document";
import { EmailList, type EmailRow } from "@/components/invoicing/email-list";
import { Panel, StatusPill, useAct } from "@/components/ops/kit";
import { QuoteEditor, type QuoteForEdit } from "@/components/quotes/quote-editor";

interface Quote extends QuoteForEdit {
  label: string; status: string; displayStatus: string; recipientName: string; recipientEmail: string | null; total: number;
  createdAt: string; sentAt: string | null; viewedAt: string | null; acceptedAt: string | null; acceptedName: string | null; acceptedIp: string | null;
  declinedAt: string | null; declineReason: string | null; convertedAt: string | null; convertedSite: { id: string; name: string } | null;
  client: { id: string; name: string } | null;
  doc: DocData; template: InvoiceTemplate; profile: CompanyProfile; logo: string | null; publicUrl: string; emailConfigured: boolean; emails: EmailRow[];
}

const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "");

export default function QuotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const act = useAct();
  const { data: q, isLoading } = useQuery<Quote>({ queryKey: ["quote", id], queryFn: () => api(`/api/quotes/${id}`), refetchInterval: 30_000 });
  const [editing, setEditing] = React.useState(false);
  const [converting, setConverting] = React.useState(false);
  const [sendEmail, setSendEmail] = React.useState(true);
  const [to, setTo] = React.useState("");
  React.useEffect(() => { if (q) setTo(q.recipientEmail ?? ""); }, [q?.recipientEmail]); // eslint-disable-line react-hooks/exhaustive-deps
  const reload = () => Promise.all([qc.invalidateQueries({ queryKey: ["quote", id] }), qc.invalidateQueries({ queryKey: ["quotes"] })]);

  if (isLoading) return <Skeleton rows={8} />;
  if (!q) return <p className="text-muted-foreground">Quote not found.</p>;
  const canSend = (q.status === "DRAFT" || q.status === "SENT") && q.displayStatus !== "EXPIRED";

  const send = () => act(async () => {
    const r = await api<{ email?: { status: string } }>(`/api/quotes/${id}`, { method: "POST", body: JSON.stringify({ action: "send", email: sendEmail, ...(sendEmail && to ? { to } : {}) }) });
    await reload();
    if (r.email?.status === "FAILED") throw new Error("Marked sent, but the email could not be delivered. Copy the link instead.");
  }, q.status === "DRAFT" ? `${q.label} sent` : `${q.label} sent again`, !q.emailConfigured && sendEmail ? "Email isn't set up, so nothing was delivered. Copy the client link and send it yourself." : undefined);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm"><Link href="/quotes"><ArrowLeft className="h-4 w-4" /> Quotes</Link></Button>
        <StatusPill status={q.displayStatus} />
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {q.status === "DRAFT" && (
            <>
              <Button variant="outline" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit</Button>
              <Button variant="outline" className="text-destructive" onClick={() => { if (confirm(`Delete draft ${q.label}?`)) act(async () => { await api(`/api/quotes/${id}`, { method: "DELETE" }); await qc.invalidateQueries({ queryKey: ["quotes"] }); router.push("/quotes"); }, "Draft deleted"); }}><Trash2 className="h-4 w-4" /> Delete</Button>
            </>
          )}
          {q.status === "ACCEPTED" && !q.convertedAt && <Button onClick={() => setConverting(true)}>Convert to client and rates</Button>}
          <Button asChild variant="outline"><a href={`/print/quotes/${id}?print=1`} target="_blank" rel="noopener"><Printer className="h-4 w-4" /> Print / PDF</a></Button>
        </span>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 overflow-x-auto rounded-md border shadow-sm">
          <div className="min-w-[640px]"><DocumentView doc={q.doc} template={q.template} profile={q.profile} logo={q.logo} /></div>
        </div>
        <div className="space-y-4">
          {canSend && (
            <Panel title={q.status === "DRAFT" ? "Send to the client" : "Send again"}>
              <div className="space-y-3 text-sm">
                <label className="flex items-center gap-2"><input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} /> Email a link to accept or decline</label>
                {sendEmail && <div className="space-y-1"><Label htmlFor="q-to">To</Label><Input id="q-to" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="client@example.com" /></div>}
                {!q.emailConfigured && <p className="notice-warn rounded-md border px-3 py-2 text-xs">Email delivery isn&apos;t set up: the email is recorded but not sent. Copy the client link below and send it yourself, or configure an email provider (RESEND_API_KEY and EMAIL_FROM).</p>}
                <Button onClick={send} disabled={sendEmail && !to}><Send className="h-4 w-4" /> {q.status === "DRAFT" ? "Send quote" : "Send again"}</Button>
              </div>
            </Panel>
          )}
          {q.status !== "DRAFT" && (
            <Panel title="Client link">
              <div className="flex gap-2">
                <Input readOnly value={q.publicUrl} aria-label="Client link" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} data-testid="quote-link" />
                <Button size="sm" variant="outline" className="h-9" onClick={() => act(() => navigator.clipboard.writeText(q.publicUrl), "Link copied")}><Copy className="h-3.5 w-3.5" /></Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">Anyone with this link can see this quote and answer it, so send it only to the client.</p>
            </Panel>
          )}
          <Panel title="History">
            <ol className="space-y-2 text-sm" data-testid="quote-history">
              <li><span className="text-muted-foreground">Created</span> {when(q.createdAt)}</li>
              {q.sentAt && <li><span className="text-muted-foreground">Sent</span> {when(q.sentAt)}</li>}
              {q.viewedAt && <li><span className="text-muted-foreground">First viewed</span> {when(q.viewedAt)}</li>}
              {q.acceptedAt && <li><span className="font-medium text-success">Accepted</span> by {q.acceptedName} {when(q.acceptedAt)}<div className="text-xs text-muted-foreground">from IP {q.acceptedIp}</div></li>}
              {q.declinedAt && <li><span className="font-medium text-destructive">Declined</span> {when(q.declinedAt)}{q.declineReason && <div className="text-muted-foreground">“{q.declineReason}”</div>}</li>}
              {q.displayStatus === "EXPIRED" && <li className="text-muted-foreground">Expired after {q.validUntil.slice(0, 10).split("-").reverse().join("/")}</li>}
              {q.convertedAt && <li><span className="font-medium">Converted</span> {when(q.convertedAt)}{q.convertedSite && <> · <Link className="underline" href={`/sites/${q.convertedSite.id}`}>{q.convertedSite.name}</Link></>}{q.client && <> for <Link className="underline" href="/clients">{q.client.name}</Link></>}</li>}
            </ol>
          </Panel>
          <Panel title="Emails"><EmailList emails={q.emails} /></Panel>
        </div>
      </div>
      <QuoteEditor open={editing} onOpenChange={setEditing} quote={q} onSaved={() => reload()} />
      <ConvertDialog quote={q} open={converting} onOpenChange={setConverting} onDone={reload} />
    </>
  );
}

function ConvertDialog({ quote, open, onOpenChange, onDone }: { quote: Quote; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const act = useAct();
  const { data: sites = [] } = useQuery<{ id: string; name: string; clientId: string | null; active: boolean }[]>({ queryKey: ["sites", "all"], queryFn: () => api(`/api/sites`), enabled: open });
  const [siteId, setSiteId] = React.useState("");
  const [name, setName] = React.useState("");
  const [address, setAddress] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (open) { setSiteId(""); setName(quote.siteName ?? ""); setAddress(quote.prospectAddress ?? ""); setBusy(false); } }, [open, quote.siteName, quote.prospectAddress]);
  const rates = ratesFromQuote(quote.lines);
  const choices = sites.filter((s) => s.active && (!s.clientId || s.clientId === quote.clientId));

  async function run() {
    setBusy(true);
    const ok = await act(async () => {
      const r = await api<{ missingBase: boolean }>(`/api/quotes/${quote.id}`, { method: "POST", body: JSON.stringify({ action: "convert", ...(siteId ? { siteId } : { siteName: name, siteAddress: address }) }) });
      if (r.missingBase) throw new Error("Converted, but the quote had no base hourly rate. Set the base rate in Bill rates before invoicing.");
    }, "Quote converted");
    setBusy(false);
    onDone();
    if (ok) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:!max-w-lg">
        <DialogHeader>
          <DialogTitle>Convert {quote.label}</DialogTitle>
          <DialogDescription>{quote.clientId ? `Sets bill rates on a location for ${quote.recipientName}.` : `Creates ${quote.recipientName} as a client and sets bill rates on its location.`}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="space-y-1"><Label htmlFor="cv-site">Location</Label>
            <Select id="cv-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              <option value="">Create a new location</option>
              {choices.map((s) => <option key={s.id} value={s.id}>{s.name}{s.clientId ? "" : " (no client yet)"}</option>)}
            </Select>
          </div>
          {!siteId && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="cv-name">Location name</Label><Input id="cv-name" value={name} onChange={(e) => setName(e.target.value)} required /></div>
              <div className="space-y-1"><Label htmlFor="cv-addr">Address</Label><Input id="cv-addr" value={address} onChange={(e) => setAddress(e.target.value)} /></div>
            </div>
          )}
          <div>
            <div className="eyebrow mb-1">Bill rates to set</div>
            {Object.keys(rates).length === 0 ? <p className="text-muted-foreground">No hourly lines with a rate type, so no rates will be set.</p> : (
              <ul className="space-y-0.5">{(Object.entries(rates) as [RateType, number][]).map(([t, r]) => <li key={t} className="flex justify-between"><span>{t === "ORDINARY" ? "Base" : RATE_LABEL[t]}</span><span className="num">{money(r)}/h</span></li>)}</ul>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={busy || (!siteId && !name.trim())} onClick={run}>{busy ? "Converting…" : "Convert"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
