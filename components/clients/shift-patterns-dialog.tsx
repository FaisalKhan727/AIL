"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Moon, Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeInput } from "@/components/ui/time-input";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { useAct } from "@/components/ops/kit";
import { DAYS, PRESETS, crossesMidnight, patternHours, type Day } from "@/lib/scheduling/patterns";

interface Pattern { id: string; siteId: string; name: string; startTime: string; endTime: string; daysOfWeek: string; headcount: number; role: string | null; active: boolean }
interface ClientLite { id: string; name: string; sites: { id: string; name: string }[] }

const DAY_LABEL: Record<Day, string> = { SUN: "S", MON: "M", TUE: "T", WED: "W", THU: "T", FRI: "F", SAT: "S" };
const DAY_NAME: Record<Day, string> = { SUN: "Sunday", MON: "Monday", TUE: "Tuesday", WED: "Wednesday", THU: "Thursday", FRI: "Friday", SAT: "Saturday" };
const ORDER: Day[] = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

/**
 * The shifts each of a client's locations runs, e.g. Day 08:00–16:00,
 * Evening 16:00–00:00, Night 00:00–08:00. The schedule's "Fill from
 * patterns" turns these into open shifts for a roster.
 */
export function ShiftPatternsDialog({ client, onClose }: { client: ClientLite | null; onClose: () => void }) {
  const qc = useQueryClient();
  const act = useAct();
  const key = ["shift-patterns", client?.id];
  const { data: patterns = [], isLoading } = useQuery<Pattern[]>({ queryKey: key, queryFn: () => api(`/api/shift-patterns?clientId=${client!.id}`), enabled: Boolean(client) });
  if (!client) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const save = (p: Pattern, patch: Partial<Omit<Pattern, "daysOfWeek">> & { daysOfWeek?: Day[] }) =>
    act(async () => { await api(`/api/shift-patterns/${p.id}`, { method: "PATCH", body: JSON.stringify(patch) }); await refresh(); });
  const add = (siteId: string) => act(async () => {
    await api(`/api/shift-patterns`, { method: "POST", body: JSON.stringify({ siteId, name: "New shift", startTime: "08:00", endTime: "16:00", daysOfWeek: DAYS, headcount: 1 }) });
    await refresh();
  }, "Shift added");
  const preset = (siteId: string, k: string) => act(async () => {
    await api(`/api/shift-patterns`, { method: "POST", body: JSON.stringify({ siteId, preset: k }) });
    await refresh();
  }, "Shifts added", "Edit the times, days and staff numbers to suit the site.");
  const remove = (p: Pattern) => act(async () => { await api(`/api/shift-patterns/${p.id}`, { method: "DELETE" }); await refresh(); }, "Shift removed", "Shifts already rostered from it are kept.");

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Shift patterns · {client.name}</DialogTitle>
          <DialogDescription>
            The regular shifts each location runs. On the schedule, &ldquo;Fill from patterns&rdquo; creates them for the week as open shifts, ready to assign. A finish at or before the start runs past midnight.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[65vh] space-y-5 overflow-y-auto pr-1">
          {client.sites.length === 0 && <p className="rounded-lg border border-dashed px-4 py-6 text-center text-[13px] text-muted-foreground">This client has no locations yet. Link its locations when editing the client.</p>}
          {client.sites.map((site) => {
            const mine = patterns.filter((p) => p.siteId === site.id);
            const perDay = mine.filter((p) => p.active).reduce((n, p) => n + patternHours(p.startTime, p.endTime) * p.headcount * p.daysOfWeek.split(",").length, 0) / 7;
            return (
              <section key={site.id}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h3 className="text-cardtitle flex-1">{site.name}</h3>
                  {mine.length > 0 && <span className="num text-[12px] text-muted-foreground">{(perDay * 7).toFixed(0)} staff-hours a week</span>}
                  <Select aria-label={`Add a preset to ${site.name}`} className="h-8 w-auto text-[13px]" value="" onChange={(e) => e.target.value && preset(site.id, e.target.value)}>
                    <option value="">Add a common pattern…</option>
                    {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                  </Select>
                  <Button size="sm" variant="outline" onClick={() => add(site.id)}><Plus /> Add shift</Button>
                </div>
                {isLoading ? <p className="text-[13px] text-muted-foreground">Loading…</p> : mine.length === 0 ? (
                  <p className="rounded-lg border border-dashed px-4 py-4 text-[13px] text-muted-foreground">No shifts set. Add one, or pick a common pattern such as three 8-hour shifts.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border">
                    <table className="w-full min-w-[760px] text-[13px]">
                      <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground">
                        <tr><th className="h-9 px-3 font-medium">Shift</th><th className="px-2 font-medium">Starts</th><th className="px-2 font-medium">Finishes</th><th className="px-2 font-medium">Days</th><th className="px-2 font-medium">Staff</th><th className="px-2 font-medium">Role</th><th className="px-2 font-medium">On</th><th /></tr>
                      </thead>
                      <tbody>
                        {mine.map((p) => <PatternRow key={p.id} p={p} onSave={(patch) => save(p, patch)} onRemove={() => remove(p)} />)}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PatternRow({ p, onSave, onRemove }: { p: Pattern; onSave: (patch: Partial<Omit<Pattern, "daysOfWeek">> & { daysOfWeek?: Day[] }) => void; onRemove: () => void }) {
  const [name, setName] = React.useState(p.name);
  const [role, setRole] = React.useState(p.role ?? "");
  React.useEffect(() => { setName(p.name); setRole(p.role ?? ""); }, [p.name, p.role]);
  const days = new Set(p.daysOfWeek.split(",") as Day[]);
  const toggle = (d: Day) => {
    const next = new Set(days);
    if (next.has(d)) next.delete(d); else next.add(d);
    if (next.size) onSave({ daysOfWeek: ORDER.filter((x) => next.has(x)) });
  };
  return (
    <tr className={cn("h-11 border-t", !p.active && "text-muted-foreground")}>
      <td className="px-3"><Input aria-label="Shift name" className="h-8 w-32" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== p.name && onSave({ name: name.trim() })} /></td>
      <td className="px-2"><TimeInput aria-label={`${p.name} start`} required className="w-32" inputClassName="h-8" value={p.startTime} onChange={(v) => v && v !== p.startTime && onSave({ startTime: v })} /></td>
      <td className="px-2">
        <span className="flex items-center gap-1.5">
          <TimeInput aria-label={`${p.name} finish`} required className="w-32" inputClassName="h-8" value={p.endTime} after={p.startTime} onChange={(v) => v && v !== p.endTime && onSave({ endTime: v })} />
          {crossesMidnight(p.startTime, p.endTime) && <Moon className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} aria-label="Finishes the next day" />}
          <span className="num whitespace-nowrap text-[12px] text-muted-foreground">{patternHours(p.startTime, p.endTime)} h</span>
        </span>
      </td>
      <td className="px-2">
        <span className="flex gap-0.5" role="group" aria-label={`${p.name} days`}>
          {ORDER.map((d) => (
            <button key={d} type="button" title={DAY_NAME[d]} aria-label={DAY_NAME[d]} aria-pressed={days.has(d)} onClick={() => toggle(d)}
              className={cn("h-7 w-7 rounded text-[12px] font-medium transition-colors", days.has(d) ? "bg-primary text-primary-foreground" : "border bg-card text-muted-foreground hover:bg-muted")}>
              {DAY_LABEL[d]}
            </button>
          ))}
        </span>
      </td>
      <td className="px-2"><Input aria-label={`${p.name} staff needed`} type="number" min={1} max={50} className="num h-8 w-16" defaultValue={p.headcount} onBlur={(e) => Number(e.target.value) >= 1 && Number(e.target.value) !== p.headcount && onSave({ headcount: Number(e.target.value) })} /></td>
      <td className="px-2"><Input aria-label={`${p.name} role`} className="h-8 w-28" placeholder="Any" value={role} onChange={(e) => setRole(e.target.value)} onBlur={() => role !== (p.role ?? "") && onSave({ role: role.trim() || null })} /></td>
      <td className="px-2"><input type="checkbox" aria-label={`${p.name} in use`} checked={p.active} onChange={(e) => onSave({ active: e.target.checked })} /></td>
      <td className="px-2 text-right"><Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label={`Remove ${p.name}`} onClick={onRemove}><Trash2 /></Button></td>
    </tr>
  );
}
