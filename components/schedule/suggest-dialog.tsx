"use client";
// Review suggested staff for a roster's open shifts and apply the chosen ones.
import * as React from "react";
import { formatInTimeZone } from "date-fns-tz";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";

interface ShiftInfo { siteName: string; startAt: string; endAt: string }
interface Suggestion { shiftId: string; guardId: string; name: string; score: number; reasons: string[]; warnings: string[]; weekHoursAfter: number; alternatives: { guardId: string; name: string; score: number }[]; shift: ShiftInfo }
interface Resp { open: number; suggestions: Suggestion[]; unfilled: { shiftId: string; reason: string; shift: ShiftInfo }[] }

export function SuggestDialog({ rosterId, tz, open, onClose, onApplied }: { rosterId: string; tz: string; open: boolean; onClose: () => void; onApplied: () => void }) {
  const { toast } = useToast();
  const [data, setData] = React.useState<Resp | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pick, setPick] = React.useState<Record<string, string>>({});
  const [on, setOn] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setData(null); setError(null);
    api<Resp>(`/api/rosters/${rosterId}/recommend`, { method: "POST", body: "{}" })
      .then((r) => {
        setData(r);
        setPick(Object.fromEntries(r.suggestions.map((s) => [s.shiftId, s.guardId])));
        // Suggestions with warnings start unticked, so they're a deliberate choice.
        setOn(new Set(r.suggestions.filter((s) => !s.warnings.length).map((s) => s.shiftId)));
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't work out suggestions."));
  }, [open, rosterId]);

  const t = (d: string, f: string) => formatInTimeZone(new Date(d), tz, f);
  const apply = async () => {
    if (!data) return;
    setBusy(true);
    try {
      const assignments = data.suggestions.filter((s) => on.has(s.shiftId)).map((s) => ({ shiftId: s.shiftId, guardId: pick[s.shiftId] }));
      const r = await api<{ applied: number; skipped: { shiftId: string; reason: string }[] }>(`/api/rosters/${rosterId}/recommend/apply`, { method: "POST", body: JSON.stringify({ assignments }) });
      toast({ title: `${r.applied} shift${r.applied === 1 ? "" : "s"} assigned`, description: r.skipped.length ? `${r.skipped.length} skipped: ${r.skipped[0].reason}` : "Publish the roster to let people know.", variant: r.applied ? "success" : "default" });
      onApplied(); onClose();
    } catch (e) {
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Suggested staff for open shifts</DialogTitle>
          <DialogDescription>
            Only people with no blocking conflict, no stated unavailability, no pending leave and valid licences are suggested. Among them, preference goes to avoiding overtime, spreading hours, people who know the location, then lower pay rates. Nothing changes until you apply.
          </DialogDescription>
        </DialogHeader>
        {error ? <p className="text-sm text-destructive">{error}</p> : !data ? <Skeleton rows={5} /> : data.open === 0 ? (
          <p className="py-6 text-center text-[13px] text-muted-foreground">This roster has no open shifts to fill.</p>
        ) : (
          <div className="max-h-[60vh] space-y-3 overflow-y-auto">
            <div className="divide-y rounded-lg border">
              {data.suggestions.map((s) => {
                const chosen = pick[s.shiftId];
                const options = [{ guardId: s.guardId, name: s.name }, ...s.alternatives];
                return (
                  <label key={s.shiftId} className="flex flex-wrap items-start gap-3 px-3 py-2.5 text-[13px]">
                    <input type="checkbox" className="mt-1" checked={on.has(s.shiftId)} onChange={(e) => setOn((p) => { const n = new Set(p); if (e.target.checked) n.add(s.shiftId); else n.delete(s.shiftId); return n; })} aria-label={`Apply suggestion for ${s.shift.siteName} ${t(s.shift.startAt, "EEE d MMM HH:mm")}`} />
                    <div className="min-w-[11rem] flex-1">
                      <div className="font-medium">{s.shift.siteName}</div>
                      <div className="num text-muted-foreground">{t(s.shift.startAt, "EEE d MMM, HH:mm")}–{t(s.shift.endAt, "HH:mm")}</div>
                    </div>
                    <div className="min-w-[14rem] flex-[2] space-y-1">
                      <select className="h-8 w-full rounded-md border bg-background px-2 text-[13px]" value={chosen} onChange={(e) => setPick((p) => ({ ...p, [s.shiftId]: e.target.value }))} aria-label="Employee">
                        {options.map((o, i) => <option key={o.guardId} value={o.guardId}>{o.name}{i === 0 ? " (best match)" : ""}</option>)}
                      </select>
                      {chosen === s.guardId && <div className="text-[12px] text-muted-foreground">{s.reasons.join(" · ")}</div>}
                      {chosen === s.guardId && s.warnings.map((w) => <div key={w} className="flex items-start gap-1 text-[12px] text-warning"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{w}</div>)}
                      {chosen !== s.guardId && <div className="text-[12px] text-muted-foreground">Checked again for conflicts when you apply.</div>}
                    </div>
                  </label>
                );
              })}
            </div>
            {data.unfilled.length > 0 && (
              <div className="rounded-lg border border-warning/25 bg-warning/[0.05] p-3 text-[13px]">
                <div className="mb-1 font-medium">{data.unfilled.length} shift{data.unfilled.length === 1 ? "" : "s"} no one can work</div>
                <ul className="space-y-0.5 text-muted-foreground">
                  {data.unfilled.map((u) => <li key={u.shiftId}>{u.shift.siteName} {t(u.shift.startAt, "EEE d MMM HH:mm")}: {u.reason}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!data || !on.size || busy} onClick={apply}>Assign {on.size} shift{on.size === 1 ? "" : "s"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
