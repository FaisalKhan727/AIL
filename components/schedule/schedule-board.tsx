"use client";
// The schedule: a week (or fortnight) grid of employees or locations by day,
// and a day timeline for adjusting times. Shifts can be dragged to another
// person or day (hold Alt to copy), resized on the timeline, copied and
// pasted, bulk-edited and undone. Labour cost and conflicts come from the
// server (award engine and conflict checks) and refresh after every change.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import * as XLSX from "xlsx";
import {
  AlertTriangle, Check, ChevronLeft, ChevronRight, Copy, Download, History, Lock, Plus, Printer, Redo2, Rows3, Search, Trash2, Undo2, Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ShiftFormDialog } from "@/components/rosters/shift-form-dialog";
import { SuggestDialog } from "@/components/schedule/suggest-dialog";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { cn } from "@/lib/utils";

type Issue = { code: string; severity: "block" | "warn"; message: string };
interface S {
  id: string; guardId: string | null; siteId: string; start: string; end: string; day: string; breakMins: number; role: string | null; notes: string | null;
  status: string; published: boolean; locked: boolean; subcontractorId: string | null; hours: number; cost: number | null; revenue: number | null; issues: Issue[];
}
interface Sched {
  roster: { id: string; name: string; status: string; startDate: string; endDate: string };
  tz: string; days: string[];
  employees: { id: string; name: string; employmentType: string; payRate: number | null; maxWeeklyHours: number | null }[];
  sites: { id: string; name: string; colour: number; billRate: number | null }[];
  shifts: S[];
  subcontractors: { id: string; name: string }[];
  perEmployee: Record<string, { hours: number; cost: number }>;
  perDay: Record<string, { hours: number; cost: number; open: number }>;
  away: Record<string, Record<string, "LEAVE" | "LEAVE_PENDING" | "UNAVAILABLE" | "PARTIAL">>;
  totals: { shifts: number; hours: number; cost: number; revenue: number; margin: number | null; open: number; unconfirmed: number; unpublished: number; blocks: number; warnings: number };
}
interface Change { id: string; actor: string; action: string; summary: string; at: string }
type Group = "employee" | "location";
type View = "week" | "day";
interface Op { label: string; undo: () => Promise<void>; redo: () => Promise<void> }

// Restrained location colours: a thin left bar, not a filled block.
const SITE_COLOURS = ["#2457D6", "#0F766E", "#B45309", "#7C3AED", "#BE185D", "#15803D", "#475569", "#C2410C"];
const AWAY_LABEL = { LEAVE: "On leave", LEAVE_PENDING: "Leave requested", UNAVAILABLE: "Unavailable", PARTIAL: "Partly unavailable" } as const;
const OPEN = "__open__";

function addDays(ymd: string, n: number) { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dayDiff(a: string, b: string) { return Math.round((new Date(`${a}T12:00:00Z`).getTime() - new Date(`${b}T12:00:00Z`).getTime()) / 86_400_000); }

/** Rosters this big (a whole large company's week) refresh every 2 minutes instead of every 30 seconds. */
const LARGE_ROSTER = 5000;

export function ScheduleBoard({ rosterId }: { rosterId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["schedule", rosterId];
  const { data, isLoading, isError, refetch, isFetching } = useQuery<Sched>({ queryKey: key, queryFn: () => api(`/api/schedule/${rosterId}`), refetchInterval: (q) => ((q.state.data?.shifts.length ?? 0) > LARGE_ROSTER ? 120_000 : 30_000), refetchIntervalInBackground: false });
  const reload = React.useCallback(async () => { await qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["roster", rosterId] }); }, [qc, rosterId]); // eslint-disable-line react-hooks/exhaustive-deps

  const [view, setView] = usePref<View>("schedule.view", "week");
  const [group, setGroup] = usePref<Group>("schedule.group", "employee");
  const [density, setDensity] = usePref<"compact" | "comfortable">("schedule.density", "comfortable");
  const [dayIdx, setDayIdx] = React.useState(0);
  const [q, setQ] = React.useState("");
  const [sel, setSel] = React.useState<Set<string>>(new Set());
  const [cell, setCell] = React.useState<{ row: string; day: string } | null>(null);
  const [clip, setClip] = React.useState<S[]>([]);
  const [undoStack, setUndo] = React.useState<Op[]>([]);
  const [redoStack, setRedo] = React.useState<Op[]>([]);
  const [menu, setMenu] = React.useState<{ x: number; y: number; shift?: S; row?: string; day?: string } | null>(null);
  const [panel, setPanel] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<{ open: boolean; initial?: Parameters<typeof ShiftFormDialog>[0]["initial"] }>({ open: false });
  const [history, setHistory] = React.useState(false);
  const [suggest, setSuggest] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const tz = data?.tz ?? "Australia/Melbourne";
  const shiftById = React.useMemo(() => new Map((data?.shifts ?? []).map((s) => [s.id, s])), [data]);

  // ---------------------------------------------------------------- server ops
  const fail = (e: unknown) => toast({ title: "That change wasn't made", description: e instanceof Error ? e.message : "", variant: "error" });
  const patch = (id: string, body: Record<string, unknown>) => api<{ warnings?: string[] }>(`/api/shifts/${id}`, { method: "PATCH", body: JSON.stringify(body) });
  const create = async (s: { guardId: string | null; siteId: string; start: string; end: string; role?: string | null; notes?: string | null }) => {
    const r = await api<{ shifts: { id: string }[]; warnings?: string[] }>(`/api/shifts`, { method: "POST", body: JSON.stringify({ rosterId, guardId: s.guardId, siteId: s.siteId, startAt: s.start, endAt: s.end, role: s.role || undefined, notes: s.notes || undefined }) });
    return { id: r.shifts[0].id, warnings: r.warnings ?? [] };
  };
  const remove = (id: string) => api(`/api/shifts/${id}`, { method: "DELETE" });
  const warn = (w: string[] | undefined) => { if (w && w.length) toast({ title: "Saved, with warnings", description: w.slice(0, 3).join(" "), variant: "default" }); };

  /** Run an operation, remember how to undo it, refresh. */
  const run = React.useCallback(async (op: Op | null) => {
    if (!op) return;
    setBusy(true);
    try { await op.redo(); setUndo((u) => [...u.slice(-49), op]); setRedo([]); } catch (e) { fail(e); } finally { setBusy(false); await reload(); }
  }, [reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const undo = React.useCallback(async () => {
    const op = undoStack[undoStack.length - 1]; if (!op) return;
    setBusy(true);
    try { await op.undo(); setUndo((u) => u.slice(0, -1)); setRedo((r) => [...r, op]); toast({ title: `Undone: ${op.label}` }); } catch (e) { fail(e); } finally { setBusy(false); await reload(); }
  }, [undoStack, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const redo = React.useCallback(async () => {
    const op = redoStack[redoStack.length - 1]; if (!op) return;
    setBusy(true);
    try { await op.redo(); setRedo((r) => r.slice(0, -1)); setUndo((u) => [...u, op]); toast({ title: `Redone: ${op.label}` }); } catch (e) { fail(e); } finally { setBusy(false); await reload(); }
  }, [redoStack, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Same wall-clock times on another day (daylight saving safe). */
  const onDay = React.useCallback((s: S, day: string) => {
    const startLocal = formatInTimeZone(new Date(s.start), tz, "HH:mm");
    const start = fromZonedTime(`${day}T${startLocal}:00`, tz);
    const end = new Date(start.getTime() + (new Date(s.end).getTime() - new Date(s.start).getTime()));
    return { start: start.toISOString(), end: end.toISOString() };
  }, [tz]);

  const moveOp = (s: S, to: { guardId?: string | null; siteId?: string; start?: string; end?: string }, label: string): Op => {
    const before = { guardId: s.guardId, siteId: s.siteId, startAt: s.start, endAt: s.end };
    const after = { guardId: to.guardId === undefined ? s.guardId : to.guardId, siteId: to.siteId ?? s.siteId, startAt: to.start ?? s.start, endAt: to.end ?? s.end };
    return { label, redo: async () => warn((await patch(s.id, after)).warnings), undo: async () => { await patch(s.id, before); } };
  };
  const createOp = (items: { guardId: string | null; siteId: string; start: string; end: string; role?: string | null; notes?: string | null }[], label: string): Op => {
    let ids: string[] = [];
    return {
      label,
      redo: async () => { ids = []; const w: string[] = []; for (const it of items) { const r = await create(it); ids.push(r.id); w.push(...r.warnings); } warn(Array.from(new Set(w))); },
      undo: async () => { for (const id of ids) await remove(id); },
    };
  };
  const deleteOp = (list: S[]): Op => {
    let ids = list.map((s) => s.id);
    return {
      label: `delete ${list.length} shift${list.length === 1 ? "" : "s"}`,
      redo: async () => { for (const id of ids) await remove(id); },
      undo: async () => { ids = []; for (const s of list) ids.push((await create(s)).id); },
    };
  };

  const assign = (s: S, guardId: string | null) => run(moveOp(s, { guardId }, guardId ? "assign" : "make open"));
  const copyTo = (list: S[], row: string, day: string) => {
    if (!data) return;
    const base = list.reduce((m, s) => (s.day < m ? s.day : m), list[0].day);
    const items = list.map((s) => {
      const t = onDay(s, addDays(day, dayDiff(s.day, base)));
      const guardId = group === "employee" ? (row === OPEN ? null : row) : s.guardId;
      const siteId = group === "location" ? row : s.siteId;
      return { guardId: list.length === 1 || group === "employee" ? guardId : s.guardId, siteId, ...t, role: s.role, notes: s.notes };
    });
    return run(createOp(items, `paste ${items.length} shift${items.length === 1 ? "" : "s"}`));
  };

  // ---------------------------------------------------------------- keyboard
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || document.querySelector('[role="dialog"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) { e.preventDefault(); redo(); }
      else if (mod && e.key.toLowerCase() === "c" && sel.size) { e.preventDefault(); const list = Array.from(sel).map((id) => shiftById.get(id)).filter(Boolean) as S[]; setClip(list); toast({ title: `Copied ${list.length} shift${list.length === 1 ? "" : "s"}`, description: "Select a cell and press ⌘V / Ctrl+V to paste." }); }
      else if (mod && e.key.toLowerCase() === "v" && clip.length && cell) { e.preventDefault(); copyTo(clip, cell.row, cell.day); }
      else if ((e.key === "Delete" || e.key === "Backspace") && sel.size) {
        e.preventDefault();
        const list = (Array.from(sel).map((id) => shiftById.get(id)).filter(Boolean) as S[]).filter((s) => !s.locked);
        if (list.length) { run(deleteOp(list)); setSel(new Set()); }
      } else if (e.key === "Escape") { setSel(new Set()); setMenu(null); setCell(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={10} />;

  const siteBy = new Map(data.sites.map((s) => [s.id, s]));
  const empBy = new Map(data.employees.map((e) => [e.id, e]));
  const days = view === "day" ? [data.days[Math.min(dayIdx, data.days.length - 1)]] : data.days;
  const needle = q.trim().toLowerCase();
  const rows: { id: string; label: string; sub: string; kind: "open" | "emp" | "site" }[] = group === "employee"
    ? [
        { id: OPEN, label: "Open shifts", sub: `${data.totals.open} to fill`, kind: "open" as const },
        ...data.employees
          .filter((e) => !needle || e.name.toLowerCase().includes(needle))
          .sort((a, b) => (data.perEmployee[b.id]?.hours ?? 0 ? 1 : 0) - (data.perEmployee[a.id]?.hours ?? 0 ? 1 : 0) || a.name.localeCompare(b.name))
          .map((e) => { const t = data.perEmployee[e.id]; return { id: e.id, label: e.name, sub: t ? `${t.hours} h · ${money(t.cost)}` : "No shifts", kind: "emp" as const }; }),
      ]
    : data.sites.filter((s) => !needle || s.name.toLowerCase().includes(needle)).map((s) => {
        const mine = data.shifts.filter((x) => x.siteId === s.id);
        return { id: s.id, label: s.name, sub: `${mine.length} shift${mine.length === 1 ? "" : "s"} · ${mine.filter((x) => !x.guardId).length} open`, kind: "site" as const };
      });
  const inCell = (row: string, day: string) => data.shifts.filter((s) => s.day === day && (group === "employee" ? (row === OPEN ? !s.guardId : s.guardId === row) : s.siteId === row));
  const selected = panel ? shiftById.get(panel) ?? null : null;
  const rowH = density === "compact" ? 48 : 72;
  const maxChips = density === "compact" ? 1 : 2;

  const onDrop = (e: React.DragEvent, row: string, day: string) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).classList.remove("ring-2");
    const id = e.dataTransfer.getData("text/x-shift");
    const s = shiftById.get(id);
    if (!s) return;
    const copy = e.altKey || e.ctrlKey || e.metaKey;
    if (copy) return copyTo([s], row, day);
    if (s.locked) return toast({ title: "This shift has been worked or paid", description: "It can't be moved. Copy it instead (hold Alt while dragging).", variant: "error" });
    const t = day !== s.day ? onDay(s, day) : {};
    const to = group === "employee" ? { guardId: row === OPEN ? null : row, ...t } : { siteId: row, ...t };
    if ((to as { guardId?: string | null }).guardId === s.guardId && !("start" in t) && !("siteId" in to && to.siteId !== s.siteId)) return;
    run(moveOp(s, to, "move"));
  };

  const exportXlsx = () => {
    const rowsOut = data.shifts.map((s) => ({
      Date: s.day.split("-").reverse().join("/"), Start: formatInTimeZone(new Date(s.start), tz, "HH:mm"), End: formatInTimeZone(new Date(s.end), tz, "HH:mm"),
      Employee: s.guardId ? empBy.get(s.guardId)?.name ?? "" : "Open shift", Location: siteBy.get(s.siteId)?.name ?? "", Role: s.role ?? "", Hours: s.hours, "Labour cost": s.cost ?? "",
      Status: s.guardId ? (s.published ? (s.status === "CONFIRMED" ? "Confirmed" : "Sent") : "Draft") : "Open", Issues: s.issues.map((i) => i.message).join(" "),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rowsOut), "Shifts");
    XLSX.writeFile(wb, `${data.roster.name.replace(/[^\w-]+/g, "-")}.xlsx`);
  };

  return (
    <div className="space-y-3" onClick={() => setMenu(null)}>
      {/* Toolbar */}
      <div className="no-print flex flex-wrap items-center gap-2">
        <Seg value={view} onChange={setView} options={[["week", data.days.length > 7 ? "Fortnight" : "Week"], ["day", "Day"]]} label="View" />
        <Seg value={group} onChange={setGroup} options={[["employee", "Employees"], ["location", "Locations"]]} label="Rows" />
        {view === "day" && (
          <span className="flex items-center gap-1">
            <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Previous day" disabled={dayIdx === 0} onClick={() => setDayIdx((i) => Math.max(0, i - 1))}><ChevronLeft /></Button>
            <span className="num min-w-[7.5rem] text-center text-[13px]">{fmtDay(days[0])}</span>
            <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Next day" disabled={dayIdx >= data.days.length - 1} onClick={() => setDayIdx((i) => Math.min(data.days.length - 1, i + 1))}><ChevronRight /></Button>
          </span>
        )}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={group === "employee" ? "Filter employees" : "Filter locations"} className="h-8 w-44 pl-7 text-[13px]" aria-label="Filter rows" />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" className="px-2" disabled={!undoStack.length || busy} onClick={undo} title="Undo (⌘Z)" aria-label="Undo"><Undo2 /></Button>
          <Button size="sm" variant="ghost" className="px-2" disabled={!redoStack.length || busy} onClick={redo} title="Redo (⇧⌘Z)" aria-label="Redo"><Redo2 /></Button>
          <Button size="sm" variant="ghost" className="px-2" onClick={() => setDensity(density === "compact" ? "comfortable" : "compact")} title={`Density: ${density}`} aria-label="Change density"><Rows3 /></Button>
          <Button size="sm" variant="ghost" className="px-2" onClick={() => setHistory(true)} title="Change history" aria-label="Change history"><History /></Button>
          <Button size="sm" variant="ghost" className="px-2" onClick={exportXlsx} title="Download as Excel" aria-label="Download as Excel"><Download /></Button>
          <Button size="sm" variant="ghost" className="px-2" onClick={() => window.print()} title="Print or save as PDF" aria-label="Print"><Printer /></Button>
          {data.totals.open > 0 && <Button size="sm" variant="outline" onClick={() => setSuggest(true)} title="Suggest who should work the open shifts">Suggest staff</Button>}
          <Button size="sm" variant="outline" onClick={() => setForm({ open: true, initial: { startAt: fromZonedTime(`${days[0]}T08:00:00`, tz), endAt: fromZonedTime(`${days[0]}T16:00:00`, tz) } })}><Plus /> Add shift</Button>
        </div>
      </div>

      {/* Totals */}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border text-[13px] sm:grid-cols-3 lg:grid-cols-6">
        <Tot label="Rostered" value={`${data.totals.hours} h`} sub={`${data.totals.shifts} shifts`} />
        <Tot label="Labour cost" value={money(data.totals.cost)} sub="Award rates + super" />
        <Tot label="Billable" value={money(data.totals.revenue)} sub={data.totals.margin === null ? "No bill rates" : `${data.totals.margin}% margin`} tone={data.totals.margin !== null && data.totals.margin < 15 ? "text-destructive" : undefined} />
        <Tot label="Open shifts" value={String(data.totals.open)} sub="Not yet assigned" tone={data.totals.open ? "text-warning" : undefined} />
        <Tot label="Conflicts" value={String(data.totals.blocks)} sub={`${data.totals.warnings} with warnings`} tone={data.totals.blocks ? "text-destructive" : undefined} />
        <Tot label="Not yet sent" value={String(data.totals.unpublished)} sub={`${data.totals.unconfirmed} awaiting reply`} />
      </div>

      {/* Bulk bar */}
      {sel.size > 1 && (
        <div className="no-print flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-[13px]">
          <span className="font-medium">{sel.size} selected</span>
          <Select className="h-8 w-48 text-[13px]" value="" aria-label="Assign selected to" onChange={(e) => {
            const g = e.target.value; if (!g) return;
            const list = (Array.from(sel).map((id) => shiftById.get(id)).filter(Boolean) as S[]).filter((s) => !s.locked);
            run({ label: `assign ${list.length}`, redo: async () => { for (const s of list) await patch(s.id, { guardId: g === OPEN ? null : g }); }, undo: async () => { for (const s of list) await patch(s.id, { guardId: s.guardId }); } });
          }}>
            <option value="">Assign to…</option>
            <option value={OPEN}>Nobody (make open)</option>
            {data.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </Select>
          <Button size="sm" variant="outline" onClick={() => { setClip(Array.from(sel).map((id) => shiftById.get(id)!).filter(Boolean)); toast({ title: `Copied ${sel.size} shifts` }); }}><Copy /> Copy</Button>
          <Button size="sm" variant="outline" className="text-destructive" onClick={() => { const list = (Array.from(sel).map((id) => shiftById.get(id)).filter(Boolean) as S[]).filter((s) => !s.locked); run(deleteOp(list)); setSel(new Set()); }}><Trash2 /> Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>Clear</Button>
        </div>
      )}

      {/* Grid */}
      {view === "week" ? (
        <WeekGrid
          data={data} rows={rows} days={days} rowH={rowH} maxChips={maxChips} group={group} sel={sel} cell={cell} siteBy={siteBy} empBy={empBy} tz={tz}
          inCell={inCell}
          onCell={(row, day) => { setCell({ row, day }); setSel(new Set()); }}
          onAdd={(row, day) => setForm({ open: true, initial: { guardId: group === "employee" && row !== OPEN ? row : undefined, siteId: group === "location" ? row : undefined, startAt: fromZonedTime(`${day}T08:00:00`, tz), endAt: fromZonedTime(`${day}T16:00:00`, tz) } })}
          onDrop={onDrop}
          onChip={(s, e) => {
            if (e.shiftKey || e.metaKey || e.ctrlKey) setSel((p) => { const n = new Set(p); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n; });
            else { setSel(new Set([s.id])); setPanel(s.id); }
          }}
          onMenu={(m) => setMenu(m)}
        />
      ) : (
        <DayTimeline
          data={data} rows={rows} day={days[0]} group={group} siteBy={siteBy} empBy={empBy} tz={tz} rowH={Math.max(rowH, 56)} sel={sel}
          onChange={(s, start, end, row) => {
            const to: { start: string; end: string; guardId?: string | null; siteId?: string } = { start, end };
            if (row !== undefined) { if (group === "employee") to.guardId = row === OPEN ? null : row; else to.siteId = row; }
            run(moveOp(s, to, "change times"));
          }}
          onChip={(s) => { setSel(new Set([s.id])); setPanel(s.id); }}
          onMenu={(m) => setMenu(m)}
        />
      )}
      <p className="no-print text-[12px] text-muted-foreground">
        Drag a shift to move it (hold Alt to copy). Shift-click to select several. ⌘C / ⌘V copy and paste into a selected cell, Delete removes, ⌘Z undoes. Use Day view to drag the start or finish.
      </p>

      {/* Context menu */}
      {menu && (
        <div role="menu" className="fixed z-50 w-56 rounded-lg border bg-popover p-1 text-[13px] shadow-[0_8px_24px_-8px_rgb(16_24_40/0.18)]" style={{ left: Math.min(menu.x, window.innerWidth - 240), top: Math.min(menu.y, window.innerHeight - 260) }} onClick={(e) => e.stopPropagation()}>
          {menu.shift ? (
            <>
              <MI onClick={() => { setPanel(menu.shift!.id); setMenu(null); }}>Open details</MI>
              <MI onClick={() => { const s = menu.shift!; setForm({ open: true, initial: { id: s.id, guardId: s.guardId ?? undefined, siteId: s.siteId, startAt: s.start, endAt: s.end, role: s.role, notes: s.notes, status: s.status } }); setMenu(null); }} disabled={menu.shift.locked}>Edit…</MI>
              <MI onClick={() => { setClip([menu.shift!]); setMenu(null); toast({ title: "Copied", description: "Select a cell and paste with ⌘V / Ctrl+V." }); }}>Copy</MI>
              <MI onClick={() => { const s = menu.shift!; setMenu(null); copyTo([s], group === "employee" ? s.guardId ?? OPEN : s.siteId, addDays(s.day, 1)); }}>Duplicate to next day</MI>
              {menu.shift.guardId && <MI onClick={() => { const s = menu.shift!; setMenu(null); assign(s, null); }} disabled={menu.shift.locked}>Make open shift</MI>}
              <div className="my-1 border-t" />
              <MI danger onClick={() => { const s = menu.shift!; setMenu(null); run(deleteOp([s])); }} disabled={menu.shift.locked}>Delete</MI>
            </>
          ) : (
            <>
              <MI onClick={() => { const { row, day } = menu; setMenu(null); setForm({ open: true, initial: { guardId: group === "employee" && row !== OPEN ? row : undefined, siteId: group === "location" ? row : undefined, startAt: fromZonedTime(`${day}T08:00:00`, tz), endAt: fromZonedTime(`${day}T16:00:00`, tz) } }); }}>Add shift here…</MI>
              <MI disabled={!clip.length} onClick={() => { const { row, day } = menu; setMenu(null); copyTo(clip, row!, day!); }}>Paste {clip.length ? `(${clip.length})` : ""}</MI>
            </>
          )}
        </div>
      )}

      {selected && <ShiftPanel s={selected} data={data} tz={tz} rosterId={rosterId} onClose={() => setPanel(null)} onReload={reload} onAssign={(g) => assign(selected, g)} onEdit={() => setForm({ open: true, initial: { id: selected.id, guardId: selected.guardId ?? undefined, siteId: selected.siteId, startAt: selected.start, endAt: selected.end, role: selected.role, notes: selected.notes, status: selected.status } })} onDelete={() => { run(deleteOp([selected])); setPanel(null); }} />}
      <HistoryDialog open={history} onClose={() => setHistory(false)} rosterId={rosterId} />
      <SuggestDialog open={suggest} onClose={() => setSuggest(false)} rosterId={rosterId} tz={tz} onApplied={reload} />
      <ShiftFormDialog open={form.open} onOpenChange={(v) => setForm((f) => ({ ...f, open: v }))} rosterId={rosterId} initial={form.initial} onSaved={reload} onDeleted={reload} />
      {isFetching && <span className="sr-only" aria-live="polite">Updating</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------- week grid

function WeekGrid({ data, rows, days, rowH, maxChips, group, sel, cell, siteBy, empBy, tz, inCell, onCell, onAdd, onDrop, onChip, onMenu }: {
  data: Sched; rows: { id: string; label: string; sub: string; kind: string }[]; days: string[]; rowH: number; maxChips: number; group: Group; sel: Set<string>; cell: { row: string; day: string } | null;
  siteBy: Map<string, Sched["sites"][number]>; empBy: Map<string, Sched["employees"][number]>; tz: string;
  inCell: (row: string, day: string) => S[]; onCell: (row: string, day: string) => void; onAdd: (row: string, day: string) => void;
  onDrop: (e: React.DragEvent, row: string, day: string) => void; onChip: (s: S, e: React.MouseEvent) => void; onMenu: (m: { x: number; y: number; shift?: S; row?: string; day?: string }) => void;
}) {
  // Only render the rows in view: rosters with hundreds of employees stay fast.
  const scroller = React.useRef<HTMLDivElement>(null);
  const [range, setRange] = React.useState<[number, number]>([0, 60]);
  React.useEffect(() => {
    const el = scroller.current; if (!el) return;
    const on = () => { const first = Math.max(0, Math.floor(el.scrollTop / rowH) - 10); setRange([first, first + Math.ceil(el.clientHeight / rowH) + 20]); };
    on(); el.addEventListener("scroll", on, { passive: true });
    return () => el.removeEventListener("scroll", on);
  }, [rowH]);
  const cols = `minmax(180px, 220px) repeat(${days.length}, minmax(${days.length > 7 ? 110 : 140}px, 1fr))`;
  const today = formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
  const visible = rows.slice(range[0], range[1]);

  return (
    <div ref={scroller} className="schedule-grid max-h-[calc(100vh-17rem)] min-h-[320px] overflow-auto rounded-lg border bg-card" role="grid" aria-label="Schedule">
      <div style={{ display: "grid", gridTemplateColumns: cols, minWidth: 220 + days.length * (days.length > 7 ? 110 : 140) }}>
        <div className="sticky left-0 top-0 z-30 flex h-12 items-end border-b border-r bg-card px-3 pb-1.5 text-[12px] font-medium text-muted-foreground">{group === "employee" ? "Employee" : "Location"}</div>
        {days.map((d) => (
          <div key={d} className={cn("sticky top-0 z-20 h-12 border-b border-r bg-card px-2 py-1.5 last:border-r-0", d === today && "bg-primary/[0.04]")}>
            <div className={cn("text-[12px] font-medium", d === today ? "text-primary" : "text-foreground")}>{fmtDay(d)}</div>
            <div className="num text-[11px] text-muted-foreground">{data.perDay[d]?.hours ?? 0} h · {money(data.perDay[d]?.cost ?? 0)}{data.perDay[d]?.open ? ` · ${data.perDay[d].open} open` : ""}</div>
          </div>
        ))}
        <div style={{ gridColumn: `1 / span ${days.length + 1}`, height: range[0] * rowH }} />
        {visible.map((r) => (
          <React.Fragment key={r.id}>
            <div className={cn("sticky left-0 z-10 flex flex-col justify-center border-b border-r bg-card px-3", r.kind === "open" && "bg-muted/40")} style={{ height: rowH }}>
              <div className="flex items-center gap-1.5 truncate text-[13px] font-medium">{r.kind === "open" && <Users className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} />}{r.label}</div>
              <div className="num truncate text-[11px] text-muted-foreground">{r.sub}</div>
            </div>
            {days.map((d) => {
              const list = inCell(r.id, d);
              const away = r.kind === "emp" ? data.away[r.id]?.[d] : undefined;
              const isSel = cell?.row === r.id && cell?.day === d;
              return (
                <div
                  key={d}
                  role="gridcell"
                  tabIndex={-1}
                  aria-selected={isSel}
                  className={cn("group relative border-b border-r p-1 transition-colors duration-100 last:border-r-0", isSel && "outline outline-2 -outline-offset-2 outline-primary/50", away === "LEAVE" && "bg-[repeating-linear-gradient(135deg,transparent,transparent_6px,hsl(var(--muted))_6px,hsl(var(--muted))_8px)]", (away === "UNAVAILABLE" || away === "LEAVE_PENDING") && "bg-muted/50", r.kind === "open" && "bg-muted/20")}
                  style={{ height: rowH }}
                  onClick={(e) => { if (e.target === e.currentTarget) onCell(r.id, d); }}
                  onDoubleClick={(e) => { if (e.target === e.currentTarget) onAdd(r.id, d); }}
                  onContextMenu={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY, row: r.id, day: d }); } }}
                  onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = e.altKey || e.ctrlKey || e.metaKey ? "copy" : "move"; e.currentTarget.classList.add("ring-2", "ring-inset", "ring-primary/40"); }}
                  onDragLeave={(e) => e.currentTarget.classList.remove("ring-2", "ring-inset", "ring-primary/40")}
                  onDrop={(e) => { e.currentTarget.classList.remove("ring-2", "ring-inset", "ring-primary/40"); onDrop(e, r.id, d); }}
                >
                  {away && !list.length && <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate text-[11px] text-muted-foreground">{AWAY_LABEL[away]}</span>}
                  <div className="flex flex-col gap-1">
                    {list.slice(0, maxChips).map((s) => <Chip key={s.id} s={s} group={group} siteBy={siteBy} empBy={empBy} tz={tz} selected={sel.has(s.id)} compact={maxChips === 1} onClick={(e) => onChip(s, e)} onMenu={(e) => { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY, shift: s }); }} />)}
                    {list.length > maxChips && <button className="text-left text-[11px] font-medium text-primary hover:underline" onClick={(e) => onChip(list[maxChips], e)}>+{list.length - maxChips} more</button>}
                  </div>
                  {!list.length && !away && <button aria-label={`Add shift ${fmtDay(d)}`} className="no-print absolute inset-1 hidden items-center justify-center rounded border border-dashed text-muted-foreground group-hover:flex" onClick={() => onAdd(r.id, d)}><Plus className="h-3.5 w-3.5" /></button>}
                </div>
              );
            })}
          </React.Fragment>
        ))}
        <div style={{ gridColumn: `1 / span ${days.length + 1}`, height: Math.max(0, rows.length - range[1]) * rowH }} />
      </div>
    </div>
  );
}

function Chip({ s, group, siteBy, empBy, tz, selected, compact, onClick, onMenu }: {
  s: S; group: Group; siteBy: Map<string, Sched["sites"][number]>; empBy: Map<string, Sched["employees"][number]>; tz: string; selected: boolean; compact: boolean;
  onClick: (e: React.MouseEvent) => void; onMenu: (e: React.MouseEvent) => void;
}) {
  const site = siteBy.get(s.siteId);
  const block = s.issues.some((i) => i.severity === "block");
  const warnI = !block && s.issues.length > 0;
  const time = `${formatInTimeZone(new Date(s.start), tz, "HH:mm")}–${formatInTimeZone(new Date(s.end), tz, "HH:mm")}`;
  const who = group === "employee" ? `${site?.name ?? ""}${!s.guardId && s.subcontractorId ? " · subcontractor" : ""}` : s.guardId ? empBy.get(s.guardId)?.name ?? "" : s.subcontractorId ? "Subcontractor" : "Open";
  const title = [`${time} · ${site?.name ?? ""}`, s.guardId ? empBy.get(s.guardId)?.name : "Open shift", s.role, s.cost !== null ? `Cost ${money(s.cost)}` : null, ...s.issues.map((i) => `${i.severity === "block" ? "Problem" : "Warning"}: ${i.message}`)].filter(Boolean).join("\n");
  return (
    <div
      draggable={!s.locked}
      onDragStart={(e) => { e.dataTransfer.setData("text/x-shift", s.id); e.dataTransfer.effectAllowed = "copyMove"; }}
      onClick={(e) => { e.stopPropagation(); onClick(e); }}
      onContextMenu={(e) => { e.stopPropagation(); onMenu(e); }}
      title={title}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Enter") onClick(e as unknown as React.MouseEvent); }}
      aria-label={`${time} ${who}${block ? ", has a problem" : warnI ? ", has a warning" : ""}`}
      className={cn(
        "relative flex cursor-grab select-none flex-col rounded-[5px] border bg-card pl-2.5 pr-1.5 text-left leading-tight transition-shadow duration-100 hover:shadow-[0_1px_3px_rgb(16_24_40/0.12)] active:cursor-grabbing",
        compact ? "h-[34px] justify-center" : "py-1",
        !s.published && s.guardId && "border-dashed",
        !s.guardId && "border-dashed bg-muted/40",
        selected && "ring-2 ring-primary/60",
        block && "border-destructive/60",
      )}
    >
      <span className="absolute inset-y-1 left-1 w-[3px] rounded-full" style={{ background: SITE_COLOURS[site?.colour ?? 0] }} />
      <span className="flex items-center gap-1">
        <span className="num text-[12px] font-medium">{time}</span>
        {s.locked && <Lock className="h-3 w-3 text-muted-foreground" strokeWidth={2} />}
        {s.status === "CONFIRMED" && <Check className="h-3 w-3 text-success" strokeWidth={2.5} />}
        {(block || warnI) && <AlertTriangle className={cn("ml-auto h-3 w-3 shrink-0", block ? "text-destructive" : "text-warning")} strokeWidth={2} />}
      </span>
      {!compact && <span className="truncate text-[11px] text-muted-foreground">{who}{s.role ? ` · ${s.role}` : ""}</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------- day timeline

const HOUR_W = 44;
const SPAN_H = 30; // 00:00 to 06:00 next day, so overnight shifts fit
function DayTimeline({ data, rows, day, group, siteBy, empBy, tz, rowH, sel, onChange, onChip, onMenu }: {
  data: Sched; rows: { id: string; label: string; sub: string; kind: string }[]; day: string; group: Group; siteBy: Map<string, Sched["sites"][number]>; empBy: Map<string, Sched["employees"][number]>;
  tz: string; rowH: number; sel: Set<string>; onChange: (s: S, start: string, end: string, row?: string) => void; onChip: (s: S) => void; onMenu: (m: { x: number; y: number; shift?: S; row?: string; day?: string }) => void;
}) {
  const dayStart = fromZonedTime(`${day}T00:00:00`, tz).getTime();
  const pxPerMin = HOUR_W / 60;
  const [drag, setDrag] = React.useState<{ id: string; mode: "move" | "start" | "end"; x0: number; y0: number; dStart: number; dEnd: number; row: number } | null>(null);
  const shiftsFor = (row: string) => data.shifts.filter((s) => {
    const st = new Date(s.start).getTime(), en = new Date(s.end).getTime();
    const inRow = group === "employee" ? (row === OPEN ? !s.guardId : s.guardId === row) : s.siteId === row;
    return inRow && en > dayStart && st < dayStart + SPAN_H * 3_600_000;
  });
  const snap = (mins: number) => Math.round(mins / 15) * 15;

  React.useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => setDrag((d) => d && ({
      ...d,
      dStart: d.mode !== "end" ? snap((e.clientX - d.x0) / pxPerMin) : 0,
      dEnd: d.mode !== "start" ? snap((e.clientX - d.x0) / pxPerMin) : 0,
      row: d.mode === "move" ? Math.round((e.clientY - d.y0) / rowH) : 0,
    }));
    const up = () => {
      setDrag((d) => {
        if (d) {
          const s = data.shifts.find((x) => x.id === d.id);
          if (s && (d.dStart || d.dEnd || d.row)) {
            const st = new Date(new Date(s.start).getTime() + d.dStart * 60_000), en = new Date(new Date(s.end).getTime() + d.dEnd * 60_000);
            const idx = rows.findIndex((r) => (group === "employee" ? (r.id === OPEN ? !s.guardId : r.id === s.guardId) : r.id === s.siteId));
            const target = d.row && rows[idx + d.row] ? rows[idx + d.row].id : undefined;
            if (en > st) onChange(s, st.toISOString(), en.toISOString(), target);
          }
        }
        return null;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, [drag?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="schedule-grid max-h-[calc(100vh-17rem)] overflow-auto rounded-lg border bg-card" aria-label="Day timeline">
      <div style={{ display: "grid", gridTemplateColumns: `220px ${SPAN_H * HOUR_W}px`, width: 220 + SPAN_H * HOUR_W }}>
        <div className="sticky left-0 top-0 z-30 h-10 border-b border-r bg-card" />
        <div className="sticky top-0 z-20 flex h-10 border-b bg-card">
          {Array.from({ length: SPAN_H }, (_, h) => <div key={h} className={cn("num shrink-0 border-l px-1 pt-1 text-[11px] text-muted-foreground", h >= 24 && "bg-muted/40")} style={{ width: HOUR_W }}>{String(h % 24).padStart(2, "0")}</div>)}
        </div>
        {rows.map((r, ri) => (
          <React.Fragment key={r.id}>
            <div className="sticky left-0 z-10 flex flex-col justify-center border-b border-r bg-card px-3" style={{ height: rowH }}>
              <div className="truncate text-[13px] font-medium">{r.label}</div>
              <div className="num truncate text-[11px] text-muted-foreground">{r.sub}</div>
            </div>
            <div className="relative border-b" style={{ height: rowH, backgroundImage: `repeating-linear-gradient(90deg, hsl(var(--border)) 0 1px, transparent 1px ${HOUR_W}px)` }}
              onContextMenu={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY, row: r.id, day }); } }}>
              {shiftsFor(r.id).map((s) => {
                const d = drag?.id === s.id ? drag : null;
                const st = (new Date(s.start).getTime() - dayStart) / 60_000 + (d?.dStart ?? 0);
                const en = (new Date(s.end).getTime() - dayStart) / 60_000 + (d?.dEnd ?? 0);
                const left = Math.max(0, st) * pxPerMin, width = Math.max(12, (Math.min(en, SPAN_H * 60) - Math.max(0, st)) * pxPerMin);
                const site = siteBy.get(s.siteId);
                const block = s.issues.some((i) => i.severity === "block");
                const label = `${formatInTimeZone(new Date(dayStart + st * 60_000), tz, "HH:mm")}–${formatInTimeZone(new Date(dayStart + en * 60_000), tz, "HH:mm")}`;
                return (
                  <div key={s.id}
                    className={cn("absolute top-1.5 flex select-none items-center overflow-hidden rounded-[5px] border bg-card pl-2.5 text-[12px] shadow-[0_1px_2px_rgb(16_24_40/0.06)]", !s.published && s.guardId && "border-dashed", !s.guardId && "border-dashed bg-muted/40", sel.has(s.id) && "ring-2 ring-primary/60", block && "border-destructive/60", d && "opacity-80 shadow-md", s.locked ? "cursor-not-allowed" : "cursor-grab")}
                    style={{ left, width, height: rowH - 12, transform: d?.row ? `translateY(${d.row * rowH}px)` : undefined, zIndex: d ? 20 : 1 }}
                    title={`${label} · ${site?.name}${s.guardId ? ` · ${empBy.get(s.guardId)?.name}` : " · open"}${s.issues.length ? `\n${s.issues.map((i) => i.message).join("\n")}` : ""}`}
                    onPointerDown={(e) => { if (s.locked || e.button !== 0) return; e.preventDefault(); setDrag({ id: s.id, mode: "move", x0: e.clientX, y0: e.clientY, dStart: 0, dEnd: 0, row: 0 }); onChip(s); }}
                    onContextMenu={(e) => { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY, shift: s }); }}
                  >
                    <span className="absolute inset-y-1 left-1 w-[3px] rounded-full" style={{ background: SITE_COLOURS[site?.colour ?? 0] }} />
                    {!s.locked && <span aria-label="Drag to change start" className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); setDrag({ id: s.id, mode: "start", x0: e.clientX, y0: e.clientY, dStart: 0, dEnd: 0, row: 0 }); }} />}
                    <span className="truncate pr-2"><span className="num font-medium">{label}</span> <span className="text-muted-foreground">{group === "employee" ? site?.name : s.guardId ? empBy.get(s.guardId)?.name : "Open"}</span></span>
                    {!s.locked && <span aria-label="Drag to change finish" className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); setDrag({ id: s.id, mode: "end", x0: e.clientX, y0: e.clientY, dStart: 0, dEnd: 0, row: 0 }); }} />}
                  </div>
                );
              })}
            </div>
            {ri === -1 && null}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------- side panel, history, bits

function ShiftPanel({ s, data, tz, rosterId, onClose, onReload, onAssign, onEdit, onDelete }: { s: S; data: Sched; tz: string; rosterId: string; onClose: () => void; onReload: () => void; onAssign: (g: string | null) => void; onEdit: () => void; onDelete: () => void }) {
  const { toast } = useToast();
  const cantMake = async () => {
    const who = data.employees.find((e) => e.id === s.guardId)?.name ?? "They";
    const reason = window.prompt(`${who} can't work this shift. Why? (e.g. called in sick)`);
    if (!reason) return;
    try {
      const r = await api<{ offeredTo: string[] }>(`/api/shifts/${s.id}/cover`, { method: "POST", body: JSON.stringify({ action: "release", reason }) });
      toast({ title: "Shift released for cover", description: r.offeredTo.length ? `Offered to ${r.offeredTo.join(", ")}.` : "Pick a replacement below or in Requests, Cover needed.", variant: "success" });
      onReload();
    } catch (e) { toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" }); }
  };
  const site = data.sites.find((x) => x.id === s.siteId);
  const { data: candidates } = useQuery<{ candidates?: { guardId: string; name: string; warnings: string[]; weekHours?: number }[] } | null>({
    queryKey: ["candidates", s.id], queryFn: () => api<{ candidates: { guardId: string; name: string; warnings: string[]; weekHours?: number }[] }>(`/api/shifts/${s.id}/candidates`).catch(() => null), staleTime: 30_000,
  });
  const { data: changes = [] } = useQuery<Change[]>({ queryKey: ["shift-history", s.id], queryFn: () => api(`/api/schedule/${rosterId}/history?shiftId=${s.id}`) });
  const ranked = candidates?.candidates ?? null;
  return (
    <aside className="no-print fixed inset-y-0 right-0 z-40 flex w-full max-w-sm flex-col border-l bg-card shadow-[-8px_0_24px_-12px_rgb(16_24_40/0.18)]" aria-label="Shift details">
      <div className="flex items-start justify-between border-b px-4 py-3">
        <div>
          <div className="text-cardtitle">{formatInTimeZone(new Date(s.start), tz, "EEE d MMM, HH:mm")}–{formatInTimeZone(new Date(s.end), tz, "HH:mm")}</div>
          <div className="text-[13px] text-muted-foreground">{site?.name}{s.role ? ` · ${s.role}` : ""} · {s.hours} h</div>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">Close</Button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-[13px]">
        <dl className="grid grid-cols-2 gap-2">
          <div><dt className="text-label">Status</dt><dd>{!s.guardId ? (s.subcontractorId ? `With ${data.subcontractors.find((c) => c.id === s.subcontractorId)?.name ?? "subcontractor"}` : "Open shift") : s.status === "CONFIRMED" ? "Confirmed" : s.published ? "Sent, awaiting reply" : "Draft (not sent)"}</dd></div>
          <div><dt className="text-label">Labour cost</dt><dd className="num">{s.cost === null ? "—" : money(s.cost)}</dd></div>
        </dl>
        {s.issues.length > 0 && (
          <ul className="space-y-1.5">
            {s.issues.map((i) => <li key={i.message} className={cn("flex gap-2 rounded-md border px-2.5 py-2", i.severity === "block" ? "border-destructive/25 bg-destructive/[0.05]" : "border-warning/25 bg-warning/[0.06]")}><AlertTriangle className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", i.severity === "block" ? "text-destructive" : "text-warning")} />{i.message}</li>)}
          </ul>
        )}
        {!s.locked && data.subcontractors.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-label">Allocate to a subcontractor</div>
            <Select value={s.subcontractorId ?? ""} aria-label="Subcontractor" onChange={async (e) => {
              await api(`/api/shifts/${s.id}`, { method: "PATCH", body: JSON.stringify({ subcontractorId: e.target.value || null }) });
              onAssign(s.guardId);
            }}>
              <option value="">Not allocated (your own staff)</option>
              {data.subcontractors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            {s.subcontractorId && <p className="text-[12px] text-muted-foreground">They see this shift in their portal and assign one of their own employees.</p>}
          </div>
        )}
        {!s.locked && (
          <div className="space-y-1.5">
            <div className="text-label">{s.guardId ? "Reassign" : "Assign"}</div>
            <Select value={s.guardId ?? ""} onChange={(e) => onAssign(e.target.value || null)} aria-label="Employee">
              <option value="">Open shift (no one assigned)</option>
              {(ranked ?? data.employees.map((e) => ({ guardId: e.id, name: e.name, warnings: [] as string[] }))).map((c) => <option key={c.guardId} value={c.guardId}>{c.name}{c.warnings.length ? ` · ${c.warnings.length} warning${c.warnings.length === 1 ? "" : "s"}` : ""}</option>)}
            </Select>
            {ranked && <p className="text-[12px] text-muted-foreground">Ranked by eligibility, hours this week and experience at this site. Employees who can&apos;t work it are left out.</p>}
          </div>
        )}
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={onEdit} disabled={s.locked}>Edit details</Button>
          {s.guardId && !s.locked && new Date(s.start) > new Date() && <Button size="sm" variant="outline" onClick={cantMake}>Can&apos;t make it</Button>}
          <Button size="sm" variant="outline" className="text-destructive" onClick={onDelete} disabled={s.locked}><Trash2 /> Delete</Button>
        </div>
        {s.locked && <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground"><Lock className="h-3.5 w-3.5" /> Worked, approved, paid or invoiced, so it can&apos;t be changed here.</p>}
        <div>
          <div className="text-label mb-1.5">History</div>
          {changes.length === 0 ? <p className="text-muted-foreground">No changes recorded.</p> : (
            <ol className="space-y-1.5">{changes.map((c) => <li key={c.id}><span className="num text-[12px] text-muted-foreground">{new Date(c.at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span> · {c.summary} <span className="text-muted-foreground">({c.actor})</span></li>)}</ol>
          )}
        </div>
      </div>
    </aside>
  );
}

function HistoryDialog({ open, onClose, rosterId }: { open: boolean; onClose: () => void; rosterId: string }) {
  const { data = [] } = useQuery<Change[]>({ queryKey: ["roster-history", rosterId], queryFn: () => api(`/api/schedule/${rosterId}/history`), enabled: open });
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Change history</DialogTitle><DialogDescription>Every shift created, moved, assigned, edited, deleted or published on this roster.</DialogDescription></DialogHeader>
        <ol className="max-h-[60vh] divide-y overflow-y-auto text-[13px]">
          {data.length === 0 && <li className="py-6 text-center text-muted-foreground">No changes yet.</li>}
          {data.map((c) => <li key={c.id} className="py-2"><div>{c.summary}</div><div className="text-[12px] text-muted-foreground">{c.actor} · {new Date(c.at).toLocaleString("en-AU")}</div></li>)}
        </ol>
      </DialogContent>
    </Dialog>
  );
}

function Seg<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-8 rounded-md border bg-card p-0.5">
      {options.map(([v, l]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)} className={cn("rounded px-2.5 text-[13px] transition-colors duration-100", value === v ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>{l}</button>)}
    </div>
  );
}
function Tot({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: string }) {
  return <div className="bg-card px-3 py-2"><div className="text-[12px] text-muted-foreground">{label}</div><div className={cn("num text-[16px] font-semibold", tone)}>{value}</div><div className="truncate text-[11px] text-muted-foreground">{sub}</div></div>;
}
function MI({ children, onClick, disabled, danger }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return <button role="menuitem" disabled={disabled} onClick={onClick} className={cn("flex h-8 w-full items-center rounded-md px-2 text-left disabled:opacity-40", danger ? "text-destructive hover:bg-destructive/[0.07]" : "hover:bg-muted")}>{children}</button>;
}
function fmtDay(ymd: string) { return new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }); }

function usePref<T extends string>(key: string, def: T): [T, (v: T) => void] {
  const [v, setV] = React.useState<T>(def);
  React.useEffect(() => { try { const s = localStorage.getItem(key); if (s) setV(s as T); } catch { /* ignore */ } }, [key]);
  return [v, (n: T) => { setV(n); try { localStorage.setItem(key, n); } catch { /* ignore */ } }];
}


