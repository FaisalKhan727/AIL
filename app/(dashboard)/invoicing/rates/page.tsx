"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Pill, useAct } from "@/components/ops/kit";

interface SiteRate {
  id: string; name: string; active: boolean; clientId: string | null; clientName: string | null;
  billRate: number | null; billRateSat: number | null; billRateSun: number | null; billRatePh: number | null; billRateNight: number | null;
}
const KEYS = ["billRate", "billRateSat", "billRateSun", "billRatePh", "billRateNight"] as const;
type Key = (typeof KEYS)[number];
const HEAD: Record<Key, string> = { billRate: "Base", billRateSat: "Saturday", billRateSun: "Sunday", billRatePh: "Public holiday", billRateNight: "Night" };
type Draft = Record<string, Partial<Record<Key, string>>>;

export default function BillRatesPage() {
  const qc = useQueryClient();
  const act = useAct();
  const { data: sites = [], isLoading } = useQuery<SiteRate[]>({ queryKey: ["bill-rates"], queryFn: () => api(`/api/bill-rates`) });
  const { data: settings } = useQuery<{ template: { nightStart: string; nightEnd: string } }>({ queryKey: ["invoice-settings"], queryFn: () => api(`/api/invoice-settings`) });
  const [draft, setDraft] = React.useState<Draft>({});
  const [all, setAll] = React.useState(false);
  const shown = sites.filter((s) => all || (s.active && s.clientId));
  const value = (s: SiteRate, k: Key) => draft[s.id]?.[k] ?? (s[k] === null ? "" : String(s[k]));
  const dirty = Object.keys(draft);
  const bad = dirty.some((id) => Object.values(draft[id]).some((v) => v !== "" && v !== undefined && !(Number(v) >= 0)));

  const save = () => act(async () => {
    const payload = dirty.map((id) => {
      const out: Record<string, string | number | null> = { id };
      for (const [k, v] of Object.entries(draft[id])) out[k] = v === "" ? null : Number(v);
      return out;
    });
    await api(`/api/bill-rates`, { method: "PUT", body: JSON.stringify({ sites: payload }) });
    setDraft({});
    await qc.invalidateQueries({ queryKey: ["bill-rates"] });
  }, "Bill rates saved");

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2"><Link href="/invoicing"><ArrowLeft className="h-4 w-4" /> Invoicing</Link></Button>
      <PageHeader
        title="Bill rates"
        description="What each location charges its client per guard-hour, excluding GST. Penalty rates are optional; a blank one bills at the base rate."
        actions={<Button disabled={!dirty.length || bad} onClick={save}>Save changes{dirty.length ? ` (${dirty.length})` : ""}</Button>}
      />
      <p className="mb-4 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
        Public holidays come from your payroll holiday list. Night applies {settings ? `${settings.template.nightStart}–${settings.template.nightEnd}` : "in the night window"} (change it in the template settings). Where more than one applies, the order is public holiday, Sunday, Saturday, night: the first one with a rate set is used.
      </p>
      <label className="mb-3 flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show inactive locations and those without a client</label>
      {isLoading ? <Skeleton rows={6} /> : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-[13px]">
            <thead className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr><th className="px-3 py-2">Location</th><th className="px-3 py-2">Client</th>{KEYS.map((k) => <th key={k} className="px-2 py-2 text-right">{HEAD[k]} $/h</th>)}</tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground">No locations linked to a client yet. Link locations to clients in Clients.</td></tr>}
              {shown.map((s) => (
                <tr key={s.id} className="h-11 border-b last:border-0">
                  <td className="px-3 font-medium">{s.name}{!s.active && <Pill tone="grey" className="ml-2">Inactive</Pill>}</td>
                  <td className="px-3 text-muted-foreground">{s.clientName ?? "—"}</td>
                  {KEYS.map((k) => (
                    <td key={k} className="px-2 py-1">
                      <Input
                        type="number" step="0.01" min="0" inputMode="decimal"
                        className="ml-auto h-8 w-24 text-right tabular-nums md:h-8"
                        aria-label={`${s.name} ${HEAD[k]} rate`}
                        placeholder={k === "billRate" ? "Not set" : "Base"}
                        value={value(s, k)}
                        onChange={(e) => setDraft((d) => ({ ...d, [s.id]: { ...d[s.id], [k]: e.target.value } }))}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
