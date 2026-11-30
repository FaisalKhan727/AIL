"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { useAct } from "@/components/ops/kit";

interface Row { clientId: string; clientName: string; active: boolean; detail: string; shiftCount: number; hours: number; amount: number; unratedSites: string[] }

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Generate one draft static guarding invoice per client for a period. */
export function BulkDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const act = useAct();
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [skip, setSkip] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    // Default: last full week, Monday to Sunday.
    const now = new Date();
    const back = ((now.getDay() + 6) % 7) + 7;
    const mon = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - back));
    const sun = new Date(mon.getTime() + 6 * 86_400_000);
    setFrom(iso(mon)); setTo(iso(sun)); setSkip(new Set()); setBusy(false);
  }, [open]);
  const ready = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const { data, isFetching } = useQuery<{ clients: Row[] }>({ queryKey: ["billable-all", from, to], queryFn: () => api(`/api/invoices/bulk?from=${from}&to=${to}`), enabled: open && ready });
  const rows = data?.clients ?? [];
  const billable = rows.filter((r) => r.shiftCount > 0);
  const chosen = billable.filter((r) => !skip.has(r.clientId));
  const unrated = rows.filter((r) => r.unratedSites.length);

  async function run() {
    setBusy(true);
    const ok = await act(async () => {
      const r = await api<{ created: number; results: { clientName: string; ok: boolean; message?: string }[] }>(`/api/invoices/bulk`, {
        method: "POST", body: JSON.stringify({ periodStart: from, periodEnd: to, clientIds: chosen.map((c) => c.clientId) }),
      });
      const bad = r.results.filter((x) => !x.ok);
      if (bad.length) throw new Error(`${r.created} created; ${bad.map((b) => `${b.clientName}: ${b.message}`).join("; ")}`);
    }, `${chosen.length} draft invoice${chosen.length === 1 ? "" : "s"} created`);
    setBusy(false);
    onDone();
    if (ok) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:!max-w-2xl">
        <DialogHeader>
          <DialogTitle>Generate static guarding invoices</DialogTitle>
          <DialogDescription>One draft per client for every approved, unbilled timesheet at their locations in the period. Each client&apos;s line detail setting is used. Review the drafts before you issue them.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 sm:w-80">
          <div className="space-y-1"><Label htmlFor="bulk-from">From</Label><Input id="bulk-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="bulk-to">To</Label><Input id="bulk-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
        {unrated.length > 0 && (
          <p className="notice-warn rounded-md border px-3 py-2 text-xs">
            Approved hours at {unrated.flatMap((r) => r.unratedSites).join(", ")} have no bill rate and are left out. <Link className="underline" href="/invoicing/rates">Set bill rates</Link>.
          </p>
        )}
        <div className="max-h-72 overflow-y-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-popover text-left text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr><th className="w-8 px-3 py-2" /><th className="px-2 py-2">Client</th><th className="px-2 py-2">Lines</th><th className="px-2 py-2 text-right">Shifts</th><th className="px-2 py-2 text-right">Hours</th><th className="px-3 py-2 text-right">Ex GST</th></tr>
            </thead>
            <tbody>
              {billable.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">{isFetching ? "Looking for approved hours…" : "No unbilled approved hours in this period."}</td></tr>}
              {billable.map((r) => (
                <tr key={r.clientId} className="h-11 border-t">
                  <td className="px-3"><input type="checkbox" aria-label={`Invoice ${r.clientName}`} checked={!skip.has(r.clientId)} onChange={(e) => setSkip((x) => { const n = new Set(x); if (e.target.checked) n.delete(r.clientId); else n.add(r.clientId); return n; })} /></td>
                  <td className="px-2">{r.clientName}</td>
                  <td className="px-2 text-xs text-muted-foreground">{r.detail === "WEEKLY_SUMMARY" ? "Weekly summary" : "Per shift"}</td>
                  <td className="num px-2 text-right">{r.shiftCount}</td>
                  <td className="num px-2 text-right">{r.hours.toFixed(2)}</td>
                  <td className="num px-3 text-right">{money(r.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <DialogFooter className="dialog-footer-sticky">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!ready || busy || chosen.length === 0} onClick={run}>{busy ? "Creating…" : `Create ${chosen.length} draft${chosen.length === 1 ? "" : "s"}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
