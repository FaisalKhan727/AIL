"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { QUOTE_UNITS, RATE_LABEL, RATE_TYPES, quoteTotals } from "@/lib/billing";
import { useAct } from "@/components/ops/kit";

export interface QuoteForEdit {
  id: string; clientId: string | null; prospectName: string | null; prospectEmail: string | null; prospectContact: string | null; prospectAbn: string | null; prospectAddress: string | null;
  siteName: string | null; description: string | null; validUntil: string; gstRate: number; weeklyHours: number | null; notes: string | null; terms: string | null;
  lines: { description: string; quantity: number; unit: string; rate: number; rateType: string | null }[];
}

interface LineDraft { description: string; quantity: string; unit: string; rate: string; rateType: string }

const STATIC_LINES: { description: string; rateType: string }[] = [
  { description: "Static guard, weekday day, per hour", rateType: "ORDINARY" },
  { description: "Static guard, weekday night, per hour", rateType: "NIGHT" },
  { description: "Static guard, Saturday, per hour", rateType: "SATURDAY" },
  { description: "Static guard, Sunday, per hour", rateType: "SUNDAY" },
  { description: "Static guard, public holiday, per hour", rateType: "PUBLIC_HOLIDAY" },
];

const iso = (d: Date) => d.toISOString().slice(0, 10);
const blank = (): LineDraft => ({ description: "", quantity: "1", unit: "hour", rate: "", rateType: "" });

export function QuoteEditor({ open, onOpenChange, quote, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; quote?: QuoteForEdit; onSaved: (id: string) => void }) {
  const act = useAct();
  const { data: clients = [] } = useQuery<{ id: string; name: string; active: boolean }[]>({ queryKey: ["clients"], queryFn: () => api(`/api/clients`), enabled: open });
  const [who, setWho] = React.useState<"client" | "prospect">("prospect");
  const [clientId, setClientId] = React.useState("");
  const [prospect, setProspect] = React.useState({ name: "", email: "", contact: "", abn: "", address: "" });
  const [siteName, setSiteName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [validUntil, setValidUntil] = React.useState("");
  const [gstRate, setGstRate] = React.useState("10");
  const [weeklyHours, setWeeklyHours] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [terms, setTerms] = React.useState("");
  const [lines, setLines] = React.useState<LineDraft[]>([]);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    const q = quote;
    setWho(q?.clientId ? "client" : "prospect");
    setClientId(q?.clientId ?? "");
    setProspect({ name: q?.prospectName ?? "", email: q?.prospectEmail ?? "", contact: q?.prospectContact ?? "", abn: q?.prospectAbn ?? "", address: q?.prospectAddress ?? "" });
    setSiteName(q?.siteName ?? ""); setDescription(q?.description ?? "");
    setValidUntil(q ? q.validUntil.slice(0, 10) : iso(new Date(Date.now() + 30 * 86_400_000)));
    setGstRate(String(q?.gstRate ?? 10)); setWeeklyHours(q?.weeklyHours ? String(q.weeklyHours) : "");
    setNotes(q?.notes ?? ""); setTerms(q?.terms ?? "");
    setLines(q ? q.lines.map((l) => ({ description: l.description, quantity: String(l.quantity), unit: l.unit, rate: String(l.rate), rateType: l.rateType ?? "" })) : STATIC_LINES.slice(0, 1).map((l) => ({ ...blank(), ...l })));
    setSaving(false);
  }, [open, quote]);

  const set = (i: number, k: keyof LineDraft, v: string) => setLines((x) => x.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const valid = lines.filter((l) => l.description.trim() && Number(l.quantity) > 0 && l.rate !== "" && Number.isFinite(Number(l.rate)));
  const totals = quoteTotals(valid.map((l) => ({ description: l.description, quantity: Number(l.quantity), unit: l.unit, rate: Number(l.rate), rateType: l.rateType || null })), Number(gstRate) || 0, Number(weeklyHours) || null);
  const addStatic = () => setLines((x) => [...x.filter((l) => l.description.trim() || l.rate), ...STATIC_LINES.filter((s) => !x.some((l) => l.rateType === s.rateType)).map((s) => ({ ...blank(), ...s }))]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (valid.length !== lines.length) return act(async () => { throw new Error("Every line needs a description, a quantity and a rate."); });
    setSaving(true);
    let id = quote?.id ?? "";
    const ok = await act(async () => {
      const body = JSON.stringify({
        clientId: who === "client" ? clientId : null,
        prospect: who === "prospect" ? { ...prospect } : null,
        siteName, description, validUntil, gstRate: Number(gstRate), weeklyHours: weeklyHours ? Number(weeklyHours) : null, notes, terms: terms || undefined,
        lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unit: l.unit, rate: Number(l.rate), rateType: l.rateType || null })),
      });
      if (quote) await api(`/api/quotes/${quote.id}`, { method: "PATCH", body });
      else id = (await api<{ id: string }>(`/api/quotes`, { method: "POST", body })).id;
    }, quote ? "Quote saved" : "Draft quote created");
    setSaving(false);
    if (ok) { onSaved(id); onOpenChange(false); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:!max-w-3xl">
        <DialogHeader>
          <DialogTitle>{quote ? "Edit quote" : "New quote"}</DialogTitle>
          <DialogDescription>Rates are ex GST. When the client accepts, converting the quote sets the location&apos;s bill rates from the hourly lines that have a rate type.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" name="who" checked={who === "prospect"} onChange={() => setWho("prospect")} /> New client</label>
            <label className="flex items-center gap-2"><input type="radio" name="who" checked={who === "client"} onChange={() => setWho("client")} /> Existing client</label>
          </div>
          {who === "client" ? (
            <div className="space-y-1"><Label htmlFor="q-client">Client</Label>
              <Select id="q-client" required value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">Select client…</option>
                {clients.filter((c) => c.active || c.id === clientId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 space-y-1 sm:col-span-1"><Label htmlFor="q-pn">Company name</Label><Input id="q-pn" required value={prospect.name} onChange={(e) => setProspect({ ...prospect, name: e.target.value })} /></div>
              <div className="col-span-2 space-y-1 sm:col-span-1"><Label htmlFor="q-pc">Contact name</Label><Input id="q-pc" value={prospect.contact} onChange={(e) => setProspect({ ...prospect, contact: e.target.value })} /></div>
              <div className="col-span-2 space-y-1 sm:col-span-1"><Label htmlFor="q-pe">Email</Label><Input id="q-pe" type="email" value={prospect.email} onChange={(e) => setProspect({ ...prospect, email: e.target.value })} /></div>
              <div className="col-span-2 space-y-1 sm:col-span-1"><Label htmlFor="q-pa">ABN</Label><Input id="q-pa" value={prospect.abn} onChange={(e) => setProspect({ ...prospect, abn: e.target.value })} /></div>
              <div className="col-span-2 space-y-1"><Label htmlFor="q-pad">Address</Label><Input id="q-pad" value={prospect.address} onChange={(e) => setProspect({ ...prospect, address: e.target.value })} /></div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="col-span-2 space-y-1"><Label htmlFor="q-site">Site</Label><Input id="q-site" value={siteName} onChange={(e) => setSiteName(e.target.value)} placeholder="Location to be guarded" /></div>
            <div className="space-y-1"><Label htmlFor="q-valid">Valid until</Label><Input id="q-valid" type="date" required value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="q-weekly">Est. hours a week</Label><Input id="q-weekly" type="number" min="0" step="0.5" value={weeklyHours} onChange={(e) => setWeeklyHours(e.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label htmlFor="q-desc">Scope of service</Label><Textarea id="q-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. One licensed guard on site Monday to Friday, 18:00–06:00" /></div>

          <div className="space-y-2">
            <div className="flex items-center gap-2"><div className="eyebrow flex-1">Lines</div><Button type="button" size="sm" variant="outline" onClick={addStatic}>Add static guard rate lines</Button></div>
            <div className="hidden grid-cols-[1fr_4.5rem_5.5rem_6.5rem_8rem_auto] gap-2 text-[11px] uppercase tracking-wider text-muted-foreground sm:grid">
              <span>Description</span><span>Qty</span><span>Unit</span><span>Rate $</span><span>Sets bill rate</span><span />
            </div>
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_4.5rem_5.5rem_6.5rem_8rem_auto]">
                <Input className="col-span-2 sm:col-span-1" aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => set(i, "description", e.target.value)} />
                <Input type="number" min="0" step="0.01" aria-label={`Line ${i + 1} quantity`} value={l.quantity} onChange={(e) => set(i, "quantity", e.target.value)} />
                <Select aria-label={`Line ${i + 1} unit`} value={l.unit} onChange={(e) => set(i, "unit", e.target.value)}>{QUOTE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</Select>
                <Input type="number" step="0.01" aria-label={`Line ${i + 1} rate`} placeholder="Rate" value={l.rate} onChange={(e) => set(i, "rate", e.target.value)} />
                <Select aria-label={`Line ${i + 1} rate type`} value={l.rateType} disabled={l.unit !== "hour"} onChange={(e) => set(i, "rateType", e.target.value)}>
                  <option value="">—</option>
                  {RATE_TYPES.map((t) => <option key={t} value={t}>{t === "ORDINARY" ? "Base" : RATE_LABEL[t]}</option>)}
                </Select>
                <Button type="button" variant="ghost" className="px-2 text-destructive" aria-label="Remove line" onClick={() => setLines((x) => x.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            <Button type="button" size="sm" variant="outline" onClick={() => setLines((x) => [...x, blank()])}><Plus className="h-3.5 w-3.5" /> Add line</Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="q-notes">Notes to the client</Label><Textarea id="q-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="q-terms">Terms</Label><Textarea id="q-terms" rows={2} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="Leave blank to use your default quote terms" /></div>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-3 border-t pt-3">
            <div className="flex items-center gap-2 text-sm"><Label htmlFor="q-gst">GST %</Label><Input id="q-gst" type="number" min="0" max="30" className="w-20" value={gstRate} onChange={(e) => setGstRate(e.target.value)} /></div>
            <dl className="w-full max-w-xs space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd className="num">{money(totals.subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted-foreground">GST</dt><dd className="num">{money(totals.gst)}</dd></div>
              <div className="flex justify-between font-semibold"><dt>Total</dt><dd className="num">{money(totals.total)}</dd></div>
              {totals.weekly && <div className="flex justify-between text-xs text-muted-foreground"><dt>Est. weekly (inc GST)</dt><dd className="num">{money(totals.weekly.total)}</dd></div>}
            </dl>
          </div>
          <DialogFooter className="dialog-footer-sticky">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving || lines.length === 0}>{saving ? "Saving…" : quote ? "Save" : "Save as draft"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
