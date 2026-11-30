"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ImageUp, X } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeInput } from "@/components/ui/time-input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { COLUMN_LABEL, LOGO_MAX_BYTES, TEMPLATE_COLUMNS, docLabel, logoError, profileGaps, type CompanyProfile, type InvoiceTemplate } from "@/lib/billing";
import { DocumentView, type DocData } from "@/components/invoicing/document";
import { Panel, useAct } from "@/components/ops/kit";

interface Settings {
  profile: CompanyProfile; template: InvoiceTemplate; logo: string | null;
  invoiceNext: number; quoteNext: number; lastInvoice: number | null; lastQuote: number | null; canEdit: boolean; emailConfigured: boolean;
}

/** Downscale a picked image to a small PNG (or JPEG if that's smaller) data URL. */
async function shrinkLogo(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Use a PNG, JPEG or WebP image.");
  if (file.size > 5_000_000) throw new Error("That image is over 5 MB.");
  const src = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error("Could not read the file")); r.readAsDataURL(file); });
  const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That image could not be opened")); i.src = src; });
  const scale = Math.min(1, 600 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * scale));
  c.height = Math.max(1, Math.round(img.height * scale));
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  const png = c.toDataURL("image/png");
  const out = png.length * 0.75 > LOGO_MAX_BYTES ? c.toDataURL("image/jpeg", 0.85) : png;
  const err = logoError(out);
  if (err) throw new Error(err);
  return out;
}

const SAMPLE_PROFILE_NOTE = "Sample lines; your real invoices use your timesheets and bill rates.";

function sampleDoc(t: InvoiceTemplate, next: number, terms: number): DocData {
  const lines = [
    { description: "Static guarding", quantity: 8, unitPrice: 0, amount: 0, serviceDate: "2026-11-02", siteName: "Sample location", guardName: "A. Guard", startTime: "06:00", endTime: "14:00", rateType: "ORDINARY" },
    { description: "Static guarding", quantity: 8, unitPrice: 0, amount: 0, serviceDate: "2026-11-02", siteName: "Sample location", guardName: "B. Guard", startTime: "22:00", endTime: "06:00", rateType: "NIGHT" },
  ];
  return {
    kind: "invoice", number: docLabel(t.invoicePrefix, next), status: "SENT", issueDate: "2026-11-09", dueDate: "2026-11-23", dueNote: `within ${terms} days`,
    periodStart: "2026-11-02", periodEnd: "2026-11-08", billTo: { name: "Sample client Pty Ltd", address: "1 Example Street\nMelbourne VIC 3000", contact: "Accounts" },
    lines, gstRate: 10, subtotal: 0, gst: 0, total: 0, notes: SAMPLE_PROFILE_NOTE,
  };
}

export default function TemplatePage() {
  const qc = useQueryClient();
  const act = useAct();
  const { data, isLoading } = useQuery<Settings>({ queryKey: ["invoice-settings"], queryFn: () => api(`/api/invoice-settings`) });
  // The latest invoice makes the most honest preview; a sample stands in until there is one.
  const { data: invoices = [] } = useQuery<{ id: string }[]>({ queryKey: ["invoices"], queryFn: () => api(`/api/invoices`) });
  const latestId = invoices[0]?.id;
  const { data: latest } = useQuery<{ doc: DocData }>({ queryKey: ["invoice", latestId], queryFn: () => api(`/api/invoices/${latestId}`), enabled: Boolean(latestId) });
  const [profile, setProfile] = React.useState<CompanyProfile | null>(null);
  const [template, setTemplate] = React.useState<InvoiceTemplate | null>(null);
  const [logo, setLogo] = React.useState<string | null>(null);
  const [invoiceNext, setInvoiceNext] = React.useState("");
  const [quoteNext, setQuoteNext] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!data) return;
    setProfile(data.profile); setTemplate(data.template); setLogo(data.logo);
    setInvoiceNext(String(data.invoiceNext)); setQuoteNext(String(data.quoteNext));
  }, [data]);

  if (isLoading || !data || !profile || !template) return <Skeleton rows={8} />;
  const ro = !data.canEdit;
  const p = (k: keyof CompanyProfile) => ({ id: `p-${k}`, value: profile[k], disabled: ro, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setProfile({ ...profile, [k]: e.target.value }) });
  const t = <K extends keyof InvoiceTemplate>(k: K, v: InvoiceTemplate[K]) => setTemplate({ ...template, [k]: v });
  const gaps = profileGaps(profile);
  const previewDoc: DocData = latest?.doc ?? sampleDoc(template, Number(invoiceNext) || data.invoiceNext, 14);

  async function save() {
    setSaving(true);
    await act(async () => {
      await api(`/api/invoice-settings`, {
        method: "PUT",
        body: JSON.stringify({
          profile, template, logo,
          ...(Number(invoiceNext) !== data!.invoiceNext ? { invoiceNext: Number(invoiceNext) } : {}),
          ...(Number(quoteNext) !== data!.quoteNext ? { quoteNext: Number(quoteNext) } : {}),
        }),
      });
      await qc.invalidateQueries({ queryKey: ["invoice-settings"] });
    }, "Template saved");
    setSaving(false);
  }

  const field = (label: string, k: keyof CompanyProfile, opts: { hint?: string; placeholder?: string; half?: boolean } = {}) => (
    <div className={opts.half === false ? "col-span-2 space-y-1" : "col-span-2 space-y-1 sm:col-span-1"}>
      <Label htmlFor={`p-${k}`}>{label}</Label>
      <Input {...p(k)} placeholder={opts.placeholder} />
      {opts.hint && <p className="text-xs text-muted-foreground">{opts.hint}</p>}
    </div>
  );

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2"><Link href="/invoicing"><ArrowLeft className="h-4 w-4" /> Invoicing</Link></Button>
      <PageHeader
        title="Invoice and quote template"
        description="Your company details, payment details and how invoices and quotes look. The preview uses the same renderer as the printed invoice."
        actions={!ro && <Button disabled={saving} onClick={save}>{saving ? "Saving…" : "Save template"}</Button>}
      />
      {ro && <p className="notice-warn mb-4 rounded-md border px-3 py-2 text-xs">Only an owner can change these. You can see them here.</p>}
      {gaps.length > 0 && <p className="notice-warn mb-4 rounded-md border px-3 py-2 text-xs">Add your {gaps.join(" and ")}: invoices can&apos;t be issued as tax invoices without them.</p>}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Panel title="Company details">
            <div className="grid grid-cols-2 gap-3">
              {field("Trading name", "tradingName")}
              {field("Legal name", "legalName", { hint: "As registered with the ABR" })}
              {field("ABN", "abn", { placeholder: "11 digits" })}
              {field("Phone", "phone")}
              <div className="col-span-2 space-y-1"><Label htmlFor="p-email">Accounts email</Label><Input type="email" {...p("email")} /><p className="text-xs text-muted-foreground">Replies to invoice and quote emails go here.</p></div>
              <div className="col-span-2 space-y-1"><Label htmlFor="p-address">Address</Label><Textarea rows={2} {...p("address")} /></div>
            </div>
          </Panel>
          <Panel title="Payment details">
            <div className="grid grid-cols-2 gap-3">
              {field("Account name", "accountName", { half: false })}
              {field("BSB", "bsb", { placeholder: "000-000" })}
              {field("Account number", "accountNumber")}
              {field("PayID", "payId", { half: false, hint: "Email, phone or ABN registered as a PayID" })}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">The invoice number is printed as the payment reference.</p>
          </Panel>
          <Panel title="Branding">
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                {logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logo} alt="Logo" className="h-12 max-w-[160px] rounded border bg-white object-contain p-1" />
                ) : <span className="text-sm text-muted-foreground">No logo</span>}
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" data-testid="logo-input" onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) await act(async () => setLogo(await shrinkLogo(f)), "Logo ready. Save to keep it");
                }} />
                <Button type="button" size="sm" variant="outline" disabled={ro} onClick={() => fileRef.current?.click()}><ImageUp /> {logo ? "Replace" : "Upload logo"}</Button>
                {logo && <Button type="button" size="sm" variant="ghost" disabled={ro} onClick={() => setLogo(null)}><X /> Remove</Button>}
              </div>
              <p className="text-xs text-muted-foreground">PNG, JPEG or WebP. It&apos;s resized to fit and stored under {LOGO_MAX_BYTES / 1000} KB.</p>
              <div className="flex items-center gap-2">
                <Label htmlFor="t-accent" className="w-28">Accent colour</Label>
                <input id="t-accent" type="color" disabled={ro} value={template.accent} onChange={(e) => t("accent", e.target.value)} className="h-9 w-12 cursor-pointer rounded border bg-card" />
                <Input aria-label="Accent colour hex" disabled={ro} value={template.accent} onChange={(e) => /^#[0-9a-fA-F]{0,6}$/.test(e.target.value) && t("accent", e.target.value)} className="w-28 font-mono" />
              </div>
            </div>
          </Panel>
          <Panel title="Columns on static guarding lines">
            <div className="grid grid-cols-3 gap-2">
              {TEMPLATE_COLUMNS.map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" disabled={ro} checked={template.columns[c]} onChange={(e) => t("columns", { ...template.columns, [c]: e.target.checked })} /> {COLUMN_LABEL[c]}
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Description and amount always show. A column only appears when some line has that detail.</p>
          </Panel>
          <Panel title="Wording">
            <div className="space-y-3">
              <div className="space-y-1"><Label htmlFor="t-header">Header text</Label><Textarea id="t-header" rows={2} disabled={ro} value={template.headerText} onChange={(e) => t("headerText", e.target.value)} placeholder="e.g. Thank you for your business" /></div>
              <div className="space-y-1"><Label htmlFor="t-terms">Payment terms</Label><Textarea id="t-terms" rows={2} disabled={ro} value={template.paymentTermsText} onChange={(e) => t("paymentTermsText", e.target.value)} placeholder="e.g. Payment within 14 days by bank transfer. Late payments may incur a fee." /></div>
              <div className="space-y-1"><Label htmlFor="t-footer">Footer text</Label><Textarea id="t-footer" rows={2} disabled={ro} value={template.footerText} onChange={(e) => t("footerText", e.target.value)} placeholder="e.g. Master licence number, insurance details" /></div>
              <div className="space-y-1"><Label htmlFor="t-qterms">Default quote terms</Label><Textarea id="t-qterms" rows={3} disabled={ro} value={template.quoteTerms} onChange={(e) => t("quoteTerms", e.target.value)} /></div>
            </div>
          </Panel>
          <Panel title="Numbering and billing rules">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="t-ip">Invoice prefix</Label><Input id="t-ip" disabled={ro} value={template.invoicePrefix} maxLength={8} onChange={(e) => t("invoicePrefix", e.target.value.replace(/[^A-Za-z0-9]/g, ""))} /></div>
              <div className="space-y-1"><Label htmlFor="t-in">Next invoice number</Label><Input id="t-in" type="number" min={(data.lastInvoice ?? 0) + 1} disabled={ro} value={invoiceNext} onChange={(e) => setInvoiceNext(e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor="t-qp">Quote prefix</Label><Input id="t-qp" disabled={ro} value={template.quotePrefix} maxLength={8} onChange={(e) => t("quotePrefix", e.target.value.replace(/[^A-Za-z0-9]/g, ""))} /></div>
              <div className="space-y-1"><Label htmlFor="t-qn">Next quote number</Label><Input id="t-qn" type="number" min={(data.lastQuote ?? 0) + 1} disabled={ro} value={quoteNext} onChange={(e) => setQuoteNext(e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor="t-ns">Night rate from</Label><TimeInput id="t-ns" required disabled={ro} value={template.nightStart} onChange={(v) => t("nightStart", v)} /></div>
              <div className="space-y-1"><Label htmlFor="t-ne">Night rate until</Label><TimeInput id="t-ne" required disabled={ro} value={template.nightEnd} after={template.nightStart} onChange={(v) => t("nightEnd", v)} /></div>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Numbers never go backwards: the next number must be above the last one used. Changing a prefix applies to new invoices and quotes only.</p>
          </Panel>
        </div>
        <div className="min-w-0">
          <div className="sticky top-4">
            <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
              <span>Preview{latest ? " of your latest invoice" : " with sample lines"}</span>
            </div>
            <div className="overflow-x-auto rounded-md border bg-neutral-200 p-3" data-testid="template-preview">
              <div className="min-w-[640px]">
                <DocumentView doc={{ ...previewDoc, number: latest ? previewDoc.number : docLabel(template.invoicePrefix, Number(invoiceNext) || data.invoiceNext) }} template={template} profile={profile} logo={logo} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
