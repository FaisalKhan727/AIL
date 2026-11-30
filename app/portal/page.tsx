"use client";
import * as React from "react";
import Papa from "papaparse";
import { signOut } from "next-auth/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, LogOut } from "lucide-react";
import { VigiloMark } from "@/components/shell/logo";
import { CompanyLogo } from "@/components/saas/company-logo";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { Pill, Tabs } from "@/components/ops/kit";

interface Me { name: string; subcontractor: string; client: string }
interface PShift { id: string; site: string; address: string; start: string; end: string; breakMins: number; role: string | null; notes: string | null; guardId: string | null; assignedElsewhere: boolean; allocated: boolean; status: string; published: boolean; locked: boolean; issues: { severity: string; message: string }[] }
interface Shifts { employees: { id: string; name: string; phone: string }[]; shifts: PShift[] }
interface TS { id: string; employee: string; site: string; rosteredStart: string; rosteredEnd: string; clockIn: string | null; clockOut: string | null; start: string; end: string; breakMins: number; hours: number; status: string; note: string | null }

const tz = "Australia/Melbourne";
const t = (iso: string) => new Date(iso).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz });
const d = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: tz });

export default function Portal() {
  const { data: me } = useQuery<Me>({ queryKey: ["portal-me"], queryFn: () => api(`/api/portal/me`) });
  const [tab, setTab] = React.useState<"shifts" | "timesheets">("shifts");
  return (
    <>
      <header className="sticky top-0 z-30 border-b bg-card">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
          <VigiloMark className="h-5 w-5" />
          <CompanyLogo src="/api/branding/logo" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[14px] font-semibold">{me?.subcontractor ?? "Subcontractor portal"}</div>
            <div className="truncate text-[12px] text-muted-foreground">{me ? `Shifts from ${me.client}` : ""}</div>
          </div>
          <span className="hidden text-[13px] text-muted-foreground sm:inline">{me?.name}</span>
          <Button variant="ghost" size="sm" onClick={() => signOut({ callbackUrl: "/login" })}><LogOut /> Sign out</Button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-5">
        <h1 className="text-title mb-1">{tab === "shifts" ? "Shifts" : "Timesheets"}</h1>
        <p className="mb-4 text-[14px] text-muted-foreground">
          {tab === "shifts" ? "Shifts allocated to your company. Assign one of your employees to each; the roster manager publishes them and your employee is texted." : "Hours your employees worked, as recorded by their clock-ins and approved by the roster manager. Use them to check your invoice."}
        </p>
        <Tabs value={tab} onChange={setTab} tabs={[{ key: "shifts", label: "Shifts" }, { key: "timesheets", label: "Timesheets" }]} />
        {tab === "shifts" ? <ShiftsTab /> : <TimesheetsTab />}
      </main>
    </>
  );
}

function ShiftsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading, isError, refetch } = useQuery<Shifts>({ queryKey: ["portal-shifts"], queryFn: () => api(`/api/portal/shifts`) });
  const [busy, setBusy] = React.useState<string | null>(null);
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={6} />;
  const now = Date.now();
  const upcoming = data.shifts.filter((s) => +new Date(s.end) >= now);
  const toFill = upcoming.filter((s) => s.allocated && !s.guardId && !s.assignedElsewhere).length;
  const assign = async (s: PShift, guardId: string) => {
    setBusy(s.id);
    try {
      const r = await api<{ warnings: string[] }>(`/api/portal/shifts/${s.id}`, { method: "PATCH", body: JSON.stringify({ guardId: guardId || null }) });
      toast({ title: guardId ? "Employee assigned" : "Employee removed", description: r.warnings.length ? r.warnings.join(" ") : undefined, variant: "success" });
      await qc.invalidateQueries({ queryKey: ["portal-shifts"] });
    } catch (e) {
      toast({ title: "Not assigned", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally { setBusy(null); }
  };
  return (
    <>
      <p className="mb-3 text-[13px]"><span className="num font-semibold">{toFill}</span> upcoming shift{toFill === 1 ? "" : "s"} to fill · <span className="num">{data.employees.length}</span> of your employees on file</p>
      {upcoming.length === 0 ? <p className="rounded-lg border bg-card px-4 py-8 text-center text-[13px] text-muted-foreground">No upcoming shifts allocated to you.</p> : (
        <div className="divide-y rounded-lg border bg-card">
          {upcoming.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-[13px]">
              <div className="w-36"><div className="font-medium">{d(s.start)}</div><div className="num text-muted-foreground">{t(s.start)}–{t(s.end)}</div></div>
              <div className="min-w-[12rem] flex-1"><div className="font-medium">{s.site}</div><div className="truncate text-muted-foreground">{s.address}{s.role ? ` · ${s.role}` : ""}</div></div>
              <div className="w-56">
                {s.assignedElsewhere ? <span className="text-muted-foreground">Filled by the client</span> : s.locked ? <span>{data.employees.find((e) => e.id === s.guardId)?.name}</span> : s.allocated ? (
                  <Select aria-label={`Employee for ${d(s.start)} ${s.site}`} value={s.guardId ?? ""} disabled={busy === s.id} onChange={(e) => assign(s, e.target.value)} className="h-9">
                    <option value="">Choose an employee…</option>
                    {data.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </Select>
                ) : <span>{data.employees.find((e) => e.id === s.guardId)?.name}</span>}
              </div>
              <div className="w-28">{!s.guardId ? <Pill tone="amber">To fill</Pill> : s.status === "CONFIRMED" ? <Pill tone="green">Confirmed</Pill> : s.published ? <Pill tone="blue">Sent</Pill> : <Pill tone="grey">Assigned</Pill>}</div>
              {s.issues.length > 0 && <div className="basis-full pl-40 text-[12px]">{s.issues.map((i) => <div key={i.message} className={cn("flex items-center gap-1", i.severity === "block" ? "text-destructive" : "text-warning")}><AlertTriangle className="h-3 w-3" />{i.message}</div>)}</div>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function TimesheetsTab() {
  const { data, isLoading, isError, refetch } = useQuery<{ timesheets: TS[] }>({ queryKey: ["portal-ts"], queryFn: () => api(`/api/portal/timesheets`) });
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={6} />;
  const rows = data.timesheets;
  const byEmp = Object.values(rows.reduce<Record<string, { name: string; hours: number; approved: number }>>((m, r) => {
    const e = (m[r.employee] ??= { name: r.employee, hours: 0, approved: 0 });
    e.hours = Math.round((e.hours + r.hours) * 100) / 100;
    if (r.status === "APPROVED") e.approved = Math.round((e.approved + r.hours) * 100) / 100;
    return m;
  }, {}));
  const download = () => {
    const csv = Papa.unparse(rows.map((r) => ({ Employee: r.employee, Date: d(r.start), Site: r.site, Rostered: `${t(r.rosteredStart)}-${t(r.rosteredEnd)}`, "Clock in": r.clockIn ? t(r.clockIn) : "", "Clock out": r.clockOut ? t(r.clockOut) : "", "Break (min)": r.breakMins, Hours: r.hours, Status: r.status })));
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "timesheets.csv"; a.click();
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between"><p className="text-[13px] text-muted-foreground">Last 14 days</p><Button size="sm" variant="outline" onClick={download} disabled={!rows.length}><Download /> CSV</Button></div>
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-3">
        {byEmp.length === 0 ? <div className="bg-card px-4 py-6 text-center text-[13px] text-muted-foreground sm:col-span-3">No hours worked by your employees in this period.</div> : byEmp.map((e) => (
          <div key={e.name} className="bg-card px-4 py-3"><div className="text-[12px] text-muted-foreground">{e.name}</div><div className="num text-[18px] font-semibold">{e.hours} h</div><div className="text-[12px] text-muted-foreground">{e.approved} h approved</div></div>
        ))}
      </div>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground"><tr><th className="h-9 px-3 font-medium">Employee</th><th className="px-3 font-medium">Date</th><th className="px-3 font-medium">Site</th><th className="px-3 font-medium">Rostered</th><th className="px-3 font-medium">Clocked</th><th className="px-3 text-right font-medium">Hours</th><th className="px-3 font-medium">Status</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="h-11 border-t">
                  <td className="px-3 font-medium">{r.employee}</td><td className="px-3">{d(r.start)}</td><td className="px-3">{r.site}</td>
                  <td className="num px-3 text-muted-foreground">{t(r.rosteredStart)}–{t(r.rosteredEnd)}</td>
                  <td className="num px-3">{r.clockIn ? t(r.clockIn) : "—"}–{r.clockOut ? t(r.clockOut) : "—"}</td>
                  <td className="num px-3 text-right">{r.hours.toFixed(2)}</td>
                  <td className="px-3">{r.status === "APPROVED" ? <Pill tone="green">Approved</Pill> : r.status === "DISPUTED" ? <Pill tone="red">Disputed</Pill> : <Pill tone="grey">Awaiting approval</Pill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
