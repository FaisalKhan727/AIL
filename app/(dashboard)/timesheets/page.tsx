"use client";
import * as React from "react";
import Link from "next/link";
import * as XLSX from "xlsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Lock, Pencil, Plus, Receipt, Trash2, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/fetcher";
import { useToast } from "@/components/ui/toast";
import { fmtDate, fmtTime, localInputToUtc, utcToLocalInput } from "@/lib/date";
import { cn } from "@/lib/utils";
import { CONTINUOUS_GAP_MINS, shiftPeriod, UNIT_LABEL, type AllowanceClaim, type AllowanceRule } from "@/lib/payroll";
import { Select } from "@/components/ui/select";
import { money } from "@/lib/ops";
import { downloadCsv } from "@/lib/csv-client";
import { Pill, Stat, StatusPill, Tabs, useAct } from "@/components/ops/kit";
import { DateTimeRange } from "@/components/ui/time-input";

interface Timesheet {
  id: string;
  guardId: string;
  guardName: string;
  siteName: string;
  role: string | null;
  rosteredStart: string;
  rosteredEnd: string;
  clockInAt: string | null;
  start: string;
  end: string;
  source: "CLOCK" | "EDITED" | "ROSTER";
  breakMins: number;
  hours: number;
  status: "PENDING" | "APPROVED" | "DISPUTED";
  note: string | null;
  approvedBy: string | null;
  flags: { code: string; label: string }[];
  payRun: { id: string; number: number; status: string } | null;
  invoiced: boolean;
  gapMins: number | null;
  shortBreakWaived: boolean;
  claims: AllowanceClaim[];
  clockInMethod?: string | null;
  clockOutMethod?: string | null;
  clockInDistanceM?: number | null;
  offSite?: boolean;
  recordedOffline?: boolean;
  breaks?: { id: string; startAt: string; endAt: string | null; paid: boolean; mins: number }[];
  pendingAdjustment?: { id: string; reason: string } | null;
  clientApproval?: { status: string; by: string | null; at: string | null } | null;
  clientQueryOpen?: boolean;
}
interface Resp { period: { start: string; end: string }; frequency: string; timesheets: Timesheet[]; allowances: AllowanceRule[]; minBreakHours: number }
type Filter = "all" | "todo" | "flagged" | "disputed" | "approved";

const dmy = (iso: string) => iso.split("-").reverse().join("/");
const METHOD: Record<string, string> = { GPS: "GPS", QR: "QR", KIOSK: "Kiosk", OFFLINE: "Offline", ADMIN: "Office" };
/** Worked minus rostered paid hours (positive = longer than rostered). */
const variance = (t: Timesheet) => {
  const rostered = (new Date(t.rosteredEnd).getTime() - new Date(t.rosteredStart).getTime()) / 3_600_000 - t.breakMins / 60;
  return Math.round((t.hours - rostered) * 100) / 100;
};
const SOURCE: Record<Timesheet["source"], [string, "green" | "blue" | "grey"]> = {
  CLOCK: ["Clocked", "green"],
  EDITED: ["Edited", "blue"],
  ROSTER: ["Roster", "grey"],
};

export default function TimesheetsPage() {
  const qc = useQueryClient();
  const act = useAct();
  const [period, setPeriod] = React.useState<{ start: string; end: string } | null>(null);
  const qs = period ? `?start=${period.start}&end=${period.end}` : "";
  const { data, isLoading } = useQuery<Resp>({ queryKey: ["timesheets", qs], queryFn: () => api(`/api/timesheets${qs}`), refetchInterval: 60_000 });
  const [filter, setFilter] = React.useState<Filter>("todo");
  const [sel, setSel] = React.useState<Set<string>>(new Set());
  const [editing, setEditing] = React.useState<Timesheet | null>(null);
  const [disputing, setDisputing] = React.useState<Timesheet | null>(null);
  const [claiming, setClaiming] = React.useState<Timesheet | null>(null);
  const allowanceName = (code: string) => data?.allowances.find((a) => a.code === code)?.name ?? code;

  React.useEffect(() => { setSel(new Set()); }, [qs, filter]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["timesheets"] });
  const all = data?.timesheets ?? [];
  const cur = data?.period;
  const open = (t: Timesheet) => !t.payRun;
  const rows = all.filter((t) =>
    filter === "all" ? true
    : filter === "todo" ? t.status === "PENDING"
    : filter === "flagged" ? t.flags.length > 0 && t.status !== "APPROVED"
    : filter === "disputed" ? t.status === "DISPUTED"
    : t.status === "APPROVED",
  );
  const selectable = rows.filter((t) => open(t) && t.status !== "APPROVED");
  const approvedHours = all.filter((t) => t.status === "APPROVED").reduce((n, t) => n + t.hours, 0);
  const clean = all.filter((t) => open(t) && t.status === "PENDING" && t.flags.length === 0);

  const { toast } = useToast();
  const patch = (t: Timesheet, body: Record<string, unknown>, ok?: string) =>
    act(async () => { await api(`/api/timesheets/${t.id}`, { method: "PATCH", body: JSON.stringify(body) }); await refresh(); }, ok);
  const approveMany = async (ids: string[]) => {
    type R = { approved: number; skipped: { id: string; reason: string }[] };
    let total = 0;
    let left: R["skipped"] = [];
    const ok = await act(async () => {
      const r = await api<R>(`/api/timesheets/approve`, { method: "POST", body: JSON.stringify({ ids }) });
      total = r.approved;
      left = r.skipped;
      const flagged = r.skipped.filter((x) => !x.reason.startsWith("Time correction"));
      if (flagged.length && window.confirm(`${flagged.length} of these ${flagged.length === 1 ? "has" : "have"} flags:\n\n${flagged.slice(0, 8).map((x) => `• ${all.find((t) => t.id === x.id)?.guardName ?? ""}: ${x.reason}`).join("\n")}${flagged.length > 8 ? "\n…" : ""}\n\nApprove ${flagged.length === 1 ? "it" : "them"} anyway?`)) {
        const r2 = await api<R>(`/api/timesheets/approve`, { method: "POST", body: JSON.stringify({ ids: flagged.map((x) => x.id), includeFlagged: true }) });
        total += r2.approved;
        left = r.skipped.filter((x) => x.reason.startsWith("Time correction")).concat(r2.skipped);
      }
      setSel(new Set());
      await refresh();
    });
    if (ok) toast({ title: `${total} timesheet${total === 1 ? "" : "s"} approved`, description: left.length ? `${left.length} left for review${left.some((x) => x.reason.startsWith("Time correction")) ? ", including time corrections waiting in Requests" : ""}.` : undefined, variant: total ? "success" : "default" });
  };

  function exportRows(kind: "csv" | "xlsx") {
    const out = all.map((t) => ({
      Guard: t.guardName,
      Date: fmtDate(t.start),
      Site: t.siteName,
      Role: t.role ?? "",
      "Rostered start": fmtTime(t.rosteredStart),
      "Rostered end": fmtTime(t.rosteredEnd),
      "Worked start": fmtTime(t.start),
      "Worked end": fmtTime(t.end),
      "Break (min)": t.breakMins,
      Hours: t.hours,
      Source: SOURCE[t.source][0],
      Status: t.status,
      "Approved by": t.approvedBy ?? "",
      Flags: t.flags.map((f) => f.label).join("; "),
      "Variance vs roster (h)": variance(t),
      "Clock method": [t.clockInMethod, t.clockOutMethod].filter(Boolean).join(" / "),
      "Client approval": t.clientQueryOpen ? "Queried" : t.clientApproval ? (t.clientApproval.status === "APPROVED_AUTO" ? "Approved (automatic)" : t.clientApproval.status === "APPROVED" ? "Approved" : t.clientApproval.status === "QUERIED" ? "Queried" : "Waiting") : "",
      Allowances: t.claims.map((c) => `${allowanceName(c.code)} × ${c.qty}`).join("; "),
      "Pay run": t.payRun ? `#${t.payRun.number}` : "",
    }));
    const name = `timesheets-${cur?.start}-to-${cur?.end}`;
    if (kind === "csv") return downloadCsv(`${name}.csv`, out);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(out), "Timesheets");
    const byGuard = Object.values(all.reduce<Record<string, { Guard: string; Shifts: number; Hours: number; Approved: number }>>((m, t) => {
      const r = (m[t.guardId] ??= { Guard: t.guardName, Shifts: 0, Hours: 0, Approved: 0 });
      r.Shifts++; r.Hours = Math.round((r.Hours + t.hours) * 100) / 100;
      if (t.status === "APPROVED") r.Approved = Math.round((r.Approved + t.hours) * 100) / 100;
      return m;
    }, {}));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(byGuard), "By guard");
    XLSX.writeFile(wb, `${name}.xlsx`);
  }

  return (
    <>
      <PageHeader
        title="Timesheets"
        description="Hours come from guards clocking in and out in the app. Approve them here; approved hours go to payroll and hourly invoices."
        actions={
          <>
            <Button variant="outline" disabled={!all.length} onClick={() => exportRows("csv")}><Download className="h-4 w-4" /> CSV</Button>
            <Button variant="outline" disabled={!all.length} onClick={() => exportRows("xlsx")}><FileSpreadsheet className="h-4 w-4" /> Excel</Button>
            <Button asChild><Link href="/payroll">Go to payroll</Link></Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" aria-label="Previous period" disabled={!cur} onClick={() => cur && setPeriod(shiftPeriod(cur, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <div className="min-w-[13rem] rounded-md border bg-card px-3 py-1.5 text-center">
          <div className="eyebrow">{data?.frequency === "FORTNIGHTLY" ? "Fortnight" : "Week"}</div>
          <div className="num text-sm font-medium">{cur ? `${dmy(cur.start)} – ${dmy(cur.end)}` : "…"}</div>
        </div>
        <Button variant="outline" size="icon" aria-label="Next period" disabled={!cur} onClick={() => cur && setPeriod(shiftPeriod(cur, 1))}><ChevronRight className="h-4 w-4" /></Button>
        {period && <Button variant="ghost" size="sm" onClick={() => setPeriod(null)}>This period</Button>}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-5">
        <Stat label="Timesheets" value={all.length} />
        <Stat label="To approve" value={all.filter((t) => t.status === "PENDING").length} tone="text-warning" />
        <Stat label="Flagged" value={all.filter((t) => t.flags.length && t.status !== "APPROVED").length} tone="text-warning" sub="Late, missing clock, long shift, short break" />
        <Stat label="Disputed" value={all.filter((t) => t.status === "DISPUTED").length} tone="text-destructive" />
        <Stat label="Approved hours" value={Math.round(approvedHours * 10) / 10} />
      </div>

      <Tabs<Filter>
        value={filter}
        onChange={setFilter}
        tabs={[
          { key: "todo", label: "To approve", count: all.filter((t) => t.status === "PENDING").length },
          { key: "flagged", label: "Flagged", count: all.filter((t) => t.flags.length && t.status !== "APPROVED").length },
          { key: "disputed", label: "Disputed", count: all.filter((t) => t.status === "DISPUTED").length },
          { key: "approved", label: "Approved", count: all.filter((t) => t.status === "APPROVED").length },
          { key: "all", label: "All", count: all.length },
        ]}
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={sel.size === 0} onClick={() => approveMany(Array.from(sel))}><Check className="h-4 w-4" /> Approve selected ({sel.size})</Button>
        <Button size="sm" variant="outline" disabled={clean.length === 0} onClick={() => approveMany(clean.map((t) => t.id))}>
          Approve all without flags ({clean.length})
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={selectable.length > 0 && selectable.every((t) => sel.has(t.id))}
                  onChange={(e) => setSel(e.target.checked ? new Set(selectable.map((t) => t.id)) : new Set())}
                />
              </TableHead>
              <TableHead>Guard</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Site</TableHead>
              <TableHead>Rostered</TableHead>
              <TableHead>Worked</TableHead>
              <TableHead className="text-right">Break</TableHead>
              <TableHead className="text-right">Hours</TableHead>
              <TableHead>Checks</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <TableRow><TableCell colSpan={11} className="py-10 text-center text-muted-foreground">Loading…</TableCell></TableRow>}
            {!isLoading && rows.length === 0 && (
              <TableRow><TableCell colSpan={11} className="py-10 text-center text-muted-foreground">
                {all.length === 0 ? "No worked shifts in this period yet." : filter === "todo" ? "Nothing waiting for approval in this period." : "Nothing in this view."}
              </TableCell></TableRow>
            )}
            {rows.map((t) => {
              const locked = !open(t);
              return (
                <TableRow key={t.id} className={cn(t.status === "DISPUTED" && "bg-destructive/[0.07]")}>
                  <TableCell>
                    {!locked && t.status !== "APPROVED" && (
                      <input type="checkbox" aria-label={`Select ${t.guardName} ${fmtDate(t.start)}`} checked={sel.has(t.id)}
                        onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n; })} />
                    )}
                  </TableCell>
                  <TableCell className="font-medium whitespace-nowrap">{t.guardName}</TableCell>
                  <TableCell className="whitespace-nowrap text-[13px]">{fmtDate(t.start)}</TableCell>
                  <TableCell className="max-w-[12rem] truncate" title={t.siteName}>{t.siteName}</TableCell>
                  <TableCell className="num whitespace-nowrap text-xs text-muted-foreground">{fmtTime(t.rosteredStart)}–{fmtTime(t.rosteredEnd)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="num text-[13px]">{fmtTime(t.start)}–{fmtTime(t.end)}</span>{" "}
                    <Pill tone={SOURCE[t.source][1]} className="ml-1">{SOURCE[t.source][0]}</Pill>
                    {t.clockInMethod && <span className="ml-1.5 text-[11px] text-muted-foreground" title={t.clockInDistanceM != null ? `${t.clockInDistanceM} m from the location at clock-in` : undefined}>{METHOD[t.clockInMethod] ?? t.clockInMethod}{t.clockOutMethod && t.clockOutMethod !== t.clockInMethod ? ` / ${METHOD[t.clockOutMethod] ?? t.clockOutMethod}` : ""}</span>}
                    {(() => { const v = variance(t); return t.source !== "ROSTER" && Math.abs(v) >= 0.25 ? <div className={`num text-[11px] ${v > 0 ? "text-warning" : "text-muted-foreground"}`}>{v > 0 ? "+" : ""}{v.toFixed(2)} h vs roster</div> : null; })()}
                  </TableCell>
                  <TableCell className="num text-right text-xs" title={t.breaks?.length ? t.breaks.map((b) => `${fmtTime(b.startAt)}–${b.endAt ? fmtTime(b.endAt) : "open"}${b.paid ? " (paid)" : ""}`).join(", ") : undefined}>
                    {t.breakMins ? `${t.breakMins}m` : "—"}
                    {t.breaks && t.breaks.length > 0 && <div className="text-[11px] text-muted-foreground">{t.breaks.length} recorded</div>}
                  </TableCell>
                  <TableCell className="num text-right font-medium">{t.hours.toFixed(2)}</TableCell>
                  <TableCell className="max-w-[14rem]">
                    {t.flags.length === 0 ? <span className="text-xs text-muted-foreground">—</span> : (
                      <span className="flex flex-wrap gap-1">
                        {t.flags.map((f) => <span key={f.code} className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-warning"><TriangleAlert className="h-3 w-3" />{f.label}</span>)}
                      </span>
                    )}
                    {t.claims.length > 0 && (
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {t.claims.map((c) => <Pill key={c.code} tone="blue">{allowanceName(c.code)}{c.qty !== 1 ? ` × ${c.qty}` : ""}</Pill>)}
                      </div>
                    )}
                    {t.pendingAdjustment && <Link href="/requests" className="mt-0.5 block text-xs text-primary hover:underline">Time correction requested</Link>}
                    {t.clientQueryOpen && <Link href="/requests?tab=client" className="mt-0.5 block text-xs text-warning hover:underline">Client queried the hours</Link>}
                    {!t.clientQueryOpen && t.clientApproval && (t.clientApproval.status === "APPROVED" || t.clientApproval.status === "APPROVED_AUTO") && (
                      <div className="mt-0.5 text-xs text-success" title={t.clientApproval.at ? `${t.clientApproval.by ?? ""} ${new Date(t.clientApproval.at).toLocaleString("en-AU")}` : undefined}>
                        {t.clientApproval.status === "APPROVED_AUTO" ? "Client approved (automatic)" : `Client approved${t.clientApproval.by ? ` by ${t.clientApproval.by}` : ""}`}
                      </div>
                    )}
                    {t.shortBreakWaived && <div className="mt-0.5 text-xs text-muted-foreground">Short-break penalty waived</div>}
                    {t.note && <div className="mt-0.5 truncate text-xs text-muted-foreground" title={t.note}>“{t.note}”</div>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <StatusPill status={t.status === "PENDING" ? "PENDING" : t.status === "APPROVED" ? "APPROVED" : "DISPUTED"} />
                    {t.payRun && <Link href={`/payroll/${t.payRun.id}`} className="ml-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><Lock className="h-3 w-3" />Run {t.payRun.number}</Link>}
                  </TableCell>
                  <TableCell>
                    {locked ? <span className="block text-right text-xs text-muted-foreground">Locked</span> : (
                      <div className="flex justify-end gap-1">
                        {t.status !== "APPROVED" && <Button size="sm" onClick={() => patch(t, { action: "approve" }, "Approved")}>Approve</Button>}
                        <Button size="sm" variant="ghost" className="px-2" aria-label="Edit times" onClick={() => setEditing(t)}><Pencil className="h-3.5 w-3.5" /></Button>
                        <Button size="sm" variant="ghost" className="px-2" aria-label="Allowances" title="Allowances and short-break penalty" onClick={() => setClaiming(t)}><Receipt className="h-3.5 w-3.5" /></Button>
                        {t.status === "APPROVED"
                          ? <Button size="sm" variant="ghost" onClick={() => patch(t, { action: "reopen" }, "Moved back to approval")}>Reopen</Button>
                          : t.status !== "DISPUTED" && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDisputing(t)}>Dispute</Button>}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <EditDialog t={editing} onClose={() => setEditing(null)} onSave={async (body, approve) => {
        if (!editing) return false;
        const ok = await patch(editing, { action: "edit", ...body }, approve ? undefined : "Timesheet updated");
        if (ok && approve) await patch(editing, { action: "approve" }, "Updated and approved");
        return ok;
      }} />
      <AllowanceDialog
        t={claiming}
        rules={data?.allowances ?? []}
        minBreakHours={data?.minBreakHours ?? 0}
        onClose={() => setClaiming(null)}
        onSave={(body) => (claiming ? patch(claiming, { action: "allowances", ...body }, "Allowances saved") : Promise.resolve(false))}
      />
      <DisputeDialog t={disputing} onClose={() => setDisputing(null)} onSave={(note) => disputing ? patch(disputing, { action: "dispute", note }, "Marked as disputed") : Promise.resolve(false)} />
    </>
  );
}

function EditDialog({ t, onClose, onSave }: { t: Timesheet | null; onClose: () => void; onSave: (body: Record<string, unknown>, approve: boolean) => Promise<boolean> }) {
  const [start, setStart] = React.useState("");
  const [end, setEnd] = React.useState("");
  const [brk, setBrk] = React.useState("0");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!t) return;
    setStart(utcToLocalInput(t.start)); setEnd(utcToLocalInput(t.end)); setBrk(String(t.breakMins)); setNote(t.note ?? ""); setBusy(false);
  }, [t]);
  if (!t) return null;
  const hrs = start && end ? Math.max(0, (localInputToUtc(end).getTime() - localInputToUtc(start).getTime()) / 3_600_000 - (Number(brk) || 0) / 60) : 0;
  const save = async (approve: boolean) => {
    setBusy(true);
    const ok = await onSave({ start: localInputToUtc(start).toISOString(), end: localInputToUtc(end).toISOString(), breakMins: Number(brk) || 0, note: note.trim() || undefined }, approve);
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit timesheet</DialogTitle>
          <DialogDescription>{t.guardName} · {t.siteName} · rostered {fmtTime(t.rosteredStart)}–{fmtTime(t.rosteredEnd)}{t.clockInAt ? ` · clocked in ${fmtTime(t.clockInAt)}` : ""}</DialogDescription>
        </DialogHeader>
        <DateTimeRange idPrefix="ts" step={5} start={start} end={end} labels={{ date: "Date", start: "Started", end: "Finished" }} onChange={(s, e) => { setStart(s); setEnd(e); }} />
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label htmlFor="ts-break">Unpaid break (minutes)</Label><Input id="ts-break" type="number" min={0} max={600} value={brk} onChange={(e) => setBrk(e.target.value)} /></div>
          <div className="space-y-1"><div className="label">Paid hours</div><div className="num pt-2 text-lg font-semibold">{hrs.toFixed(2)}</div></div>
        </div>
        <div className="space-y-1"><Label htmlFor="ts-note">Reason for the change</Label><Textarea id="ts-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Forgot to clock out; supervisor confirmed finish at 02:10" /></div>
        <DialogFooter className="dialog-footer-sticky">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="outline" disabled={busy} onClick={() => save(false)}>Save</Button>
          <Button disabled={busy} onClick={() => save(true)}>Save and approve</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DisputeDialog({ t, onClose, onSave }: { t: Timesheet | null; onClose: () => void; onSave: (note: string) => Promise<boolean> }) {
  const [note, setNote] = React.useState("");
  React.useEffect(() => { setNote(""); }, [t]);
  if (!t) return null;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await onSave(note.trim())) onClose(); }}>
          <DialogHeader>
            <DialogTitle>Dispute timesheet</DialogTitle>
            <DialogDescription>{t.guardName} · {fmtDate(t.start)} · {t.siteName}. It stays out of payroll until it&apos;s fixed and approved.</DialogDescription>
          </DialogHeader>
          <Textarea rows={3} autoFocus required minLength={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What's wrong: e.g. site manager says guard left at 23:00" aria-label="Reason" />
          <DialogFooter className="dialog-footer-sticky">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="destructive">Mark disputed</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AllowanceDialog({ t, rules, minBreakHours, onClose, onSave }: {
  t: Timesheet | null;
  rules: AllowanceRule[];
  minBreakHours: number;
  onClose: () => void;
  onSave: (body: { claims: AllowanceClaim[]; shortBreakWaived: boolean }) => Promise<boolean>;
}) {
  const [claims, setClaims] = React.useState<{ code: string; qty: string }[]>([]);
  const [waived, setWaived] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!t) return;
    setClaims(t.claims.map((c) => ({ code: c.code, qty: String(c.qty) })));
    setWaived(t.shortBreakWaived);
    setBusy(false);
  }, [t]);
  if (!t) return null;
  const rule = (code: string) => rules.find((r) => r.code === code);
  const gapH = t.gapMins !== null ? Math.round((t.gapMins / 60) * 10) / 10 : null;
  const short = t.gapMins !== null && minBreakHours > 0 && t.gapMins >= CONTINUOUS_GAP_MINS && t.gapMins < minBreakHours * 60;
  const valid = claims.every((c) => rule(c.code) && Number(c.qty) > 0);
  const save = async () => {
    setBusy(true);
    const ok = await onSave({ claims: claims.map((c) => ({ code: c.code, qty: Number(c.qty) })), shortBreakWaived: waived });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Allowances</DialogTitle>
          <DialogDescription>{t.guardName} · {fmtDate(t.start)} · {t.siteName}. Standing allowances set on the guard or site are added automatically; claim anything else here. Saving sends the timesheet back for approval.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {claims.length === 0 && <p className="text-sm text-muted-foreground">Nothing claimed on this shift.</p>}
          {claims.map((c, i) => {
            const r = rule(c.code);
            return (
              <div key={i} className="grid grid-cols-[1fr_6rem_auto] items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor={`cl-${i}`} className={cn(i > 0 && "sr-only")}>Allowance</Label>
                  <Select id={`cl-${i}`} value={c.code} onChange={(e) => setClaims((l) => l.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))}>
                    {!r && <option value={c.code}>{c.code} (no longer in pay rules)</option>}
                    {rules.map((a) => <option key={a.code} value={a.code}>{a.name} · {money(a.amount)} {UNIT_LABEL[a.unit]}</option>)}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`cq-${i}`} className={cn(i > 0 && "sr-only")}>{r?.unit === "KM" ? "Kilometres" : r?.unit === "HOUR" ? "Hours" : "Quantity"}</Label>
                  <Input id={`cq-${i}`} type="number" min="0" step={r?.unit === "KM" || r?.unit === "HOUR" ? "0.1" : "1"} value={c.qty} onChange={(e) => setClaims((l) => l.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
                </div>
                <Button type="button" variant="ghost" className="px-2 text-destructive" aria-label="Remove allowance" onClick={() => setClaims((l) => l.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
              </div>
            );
          })}
          <Button type="button" size="sm" variant="outline" disabled={!rules.length} onClick={() => setClaims((l) => [...l, { code: rules.find((a) => a.code === "MEAL")?.code ?? rules[0].code, qty: "1" }])}>
            <Plus className="h-4 w-4" /> Add allowance
          </Button>
        </div>
        <div className="rounded-md border px-3 py-2 text-sm">
          <div className="font-medium">Break before this shift</div>
          <p className="text-xs text-muted-foreground">
            {gapH === null ? "No earlier shift found in the two days before." : `${gapH} h since the guard's previous shift ended.`}
            {minBreakHours > 0 ? ` Less than ${minBreakHours} h off is paid at the short-break rate.` : " The short-break penalty is off in the pay rules."}
          </p>
          <label className="mt-1.5 flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={waived} onChange={(e) => setWaived(e.target.checked)} />
            <span>Waive the short-break penalty for this shift<span className="block text-xs text-muted-foreground">For example a shift swap the guard asked for, or a broken shift paid the broken shift allowance. {short ? "This shift would otherwise get it." : ""}</span></span>
          </label>
        </div>
        <DialogFooter className="dialog-footer-sticky">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !valid} onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
