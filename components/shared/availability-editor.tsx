"use client";
// Weekly availability pattern plus one-off unavailable dates. Shared by the
// staff app (an employee's own) and the admin employee page.
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeInput } from "@/components/ui/time-input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { DAY_NAMES, type AvailabilityView, type DayMode, type DayPattern } from "@/lib/scheduling/self-service";

const MODES: { value: DayMode; label: string }[] = [
  { value: "any", label: "No preference" },
  { value: "all", label: "Available all day" },
  { value: "hours", label: "Specific hours" },
  { value: "off", label: "Unavailable" },
];
// Monday first, as rosters are laid out.
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const au = (s: string) => s.split("-").reverse().join("/");

export function AvailabilityEditor({ endpoint, large = false, onSaved }: { endpoint: string; large?: boolean; onSaved?: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading, isError, refetch } = useQuery<AvailabilityView>({ queryKey: ["availability", endpoint], queryFn: () => api(endpoint) });
  const [weekly, setWeekly] = React.useState<DayPattern[]>([]);
  const [dates, setDates] = React.useState<{ date: string; note: string | null }[]>([]);
  const [newDate, setNewDate] = React.useState("");
  const [newNote, setNewNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);

  React.useEffect(() => {
    if (!data || dirty) return;
    setWeekly(data.weekly);
    setDates(data.dates);
  }, [data, dirty]);

  const h = large ? "h-11 md:h-11" : "";
  const setDay = (dow: number, patch: Partial<DayPattern>) => {
    setDirty(true);
    setWeekly((w) => w.map((d) => (d.dayOfWeek === dow ? { ...d, ...patch, ...(patch.mode === "hours" && !d.start ? { start: "07:00", end: "19:00" } : {}) } : d)));
  };

  async function save() {
    setSaving(true);
    try {
      const fresh = await api<AvailabilityView>(endpoint, { method: "PUT", body: JSON.stringify({ weekly, dates }) });
      qc.setQueryData(["availability", endpoint], fresh);
      setDirty(false);
      toast({ title: "Availability saved", description: large ? "Managers see it when they roster you." : undefined, variant: "success" });
      onSaved?.();
    } catch (e) {
      toast({ title: "Couldn't save", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  function addDate() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return;
    setDirty(true);
    setDates((d) => [...d.filter((x) => x.date !== newDate), { date: newDate, note: newNote.trim() || null }].sort((a, b) => a.date.localeCompare(b.date)));
    setNewDate("");
    setNewNote("");
  }

  if (isError) return <p className="text-sm text-destructive">Availability couldn&apos;t be loaded. <button className="underline" onClick={() => refetch()}>Try again</button></p>;
  if (isLoading || !weekly.length) return <p className="text-sm text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-5">
      <section>
        <div className="eyebrow mb-2">Each week</div>
        <ul className="divide-y rounded-lg border bg-card">
          {ORDER.map((dow) => {
            const d = weekly.find((x) => x.dayOfWeek === dow) ?? { dayOfWeek: dow, mode: "any" as DayMode };
            return (
              <li key={dow} className="flex flex-wrap items-center gap-2 p-2.5" data-testid={`avail-day-${dow}`}>
                <span className="w-24 shrink-0 text-sm font-medium">{DAY_NAMES[dow]}</span>
                <Select aria-label={`${DAY_NAMES[dow]} availability`} className={cn("min-w-0 flex-1 sm:max-w-[13rem]", h)} value={d.mode} onChange={(e) => setDay(dow, { mode: e.target.value as DayMode })}>
                  {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </Select>
                {d.mode === "hours" && (
                  <span className="flex w-full items-center gap-1.5 sm:w-auto">
                    <TimeInput aria-label={`${DAY_NAMES[dow]} from`} className="w-full sm:w-32" inputClassName={h} value={d.start ?? ""} onChange={(v) => setDay(dow, { start: v })} placeholder="From" />
                    <span className="text-muted-foreground">to</span>
                    <TimeInput aria-label={`${DAY_NAMES[dow]} until`} className="w-full sm:w-32" inputClassName={h} value={d.end ?? ""} after={d.start || null} onChange={(v) => setDay(dow, { end: v })} placeholder="Until" />
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-1.5 text-xs text-muted-foreground">Hours that finish earlier than they start run overnight (e.g. 22:00 to 06:00).</p>
      </section>

      <section>
        <div className="eyebrow mb-2">Days I can&apos;t work</div>
        {dates.length > 0 && (
          <ul className="mb-2 divide-y rounded-lg border bg-card">
            {dates.map((d) => (
              <li key={d.date} className="flex items-center justify-between gap-2 p-2.5 text-sm">
                <span><span className="num font-medium">{au(d.date)}</span>{d.note && <span className="text-muted-foreground"> · {d.note}</span>}</span>
                <Button variant="ghost" size="icon" className={cn(large && "h-11 w-11")} aria-label={`Remove ${au(d.date)}`} onClick={() => { setDirty(true); setDates((x) => x.filter((y) => y.date !== d.date)); }}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Input type="date" aria-label="Unavailable date" className={cn("w-full sm:w-44", h)} value={newDate} onChange={(e) => setNewDate(e.target.value)} />
          <Input placeholder="Note (optional)" aria-label="Note" maxLength={200} className={cn("min-w-0 flex-1", h)} value={newNote} onChange={(e) => setNewNote(e.target.value)} />
          <Button variant="outline" className={cn(large && "h-11")} disabled={!newDate} onClick={addDate}>Add date</Button>
        </div>
      </section>

      <Button className={cn("w-full sm:w-auto", large && "h-12 text-base")} disabled={saving || !dirty} onClick={save}>
        {saving ? "Saving…" : dirty ? "Save availability" : "Saved"}
      </Button>
    </div>
  );
}
