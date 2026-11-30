"use client";
import * as React from "react";
import { todayLocal } from "@/lib/date";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeInput } from "@/components/ui/time-input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSession } from "next-auth/react";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { NOTES as HOLIDAY_NOTES } from "@/lib/holidays-au";
import { money } from "@/lib/ops";
import { ALLOWANCE_UNITS, AU_STATES, CATEGORY_LABEL, periodFor, RATE_CATEGORIES, shiftPeriod, UNIT_LABEL, type AllowanceRule, type PayRules, type RateTable } from "@/lib/payroll";
import { DataTable, Panel, Pill, Tabs, useAct, type Col } from "@/components/ops/kit";

interface RunRow {
  id: string; number: number; status: string; periodStart: string; periodEnd: string; payDate: string;
  shiftCount: number; people: unknown[]; totals: { hours: number; gross: number; super: number }; exportedTo: string | null; exportedAt: string | null;
}
interface Settings { rules: PayRules; frequency: "WEEKLY" | "FORTNIGHTLY"; anchor: string; tz: string; defaults: PayRules }
interface Holiday { id: string; date: string; name: string; state: string; fromTime: string | null }
interface HolidayResp { holidays: Holiday[]; statesInUse: string[]; homeState: string }
interface Versions { currentId: string | null; owners: number; versions: { id: string; name: string; effectiveFrom: string; status: string; source: string | null; notes: string | null; createdBy: string; approvedBy: string | null; approvedAt: string | null; rules: PayRules }[] }

const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export default function PayrollPage() {
  const [tab, setTab] = React.useState<"runs" | "rules" | "holidays">("runs");
  // Deep links such as /payroll?tab=rules (from the setup checklist).
  React.useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "rules" || t === "holidays") setTab(t);
  }, []);
  return (
    <>
      <PageHeader
        title="Payroll"
        description="Turn approved timesheets into pay runs with award penalty rates and super, then send them to your payroll system."
      />
      <p className="mb-4 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
        Vigilo works out hours, gross pay and super. Tax withholding, payslips and Single Touch Payroll reporting to the ATO are done by your payroll system (Xero, MYOB or Employment Hero) when you process the exported run there.
      </p>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: "runs", label: "Pay runs" }, { key: "rules", label: "Pay rules" }, { key: "holidays", label: "Public holidays" }]} />
      {tab === "runs" && <Runs />}
      {tab === "rules" && <Rules />}
      {tab === "holidays" && <Holidays />}
    </>
  );
}

function Runs() {
  const router = useRouter();
  const act = useAct();
  const { data: runs = [], isLoading } = useQuery<RunRow[]>({ queryKey: ["pay-runs"], queryFn: () => api(`/api/pay-runs`) });
  const { data: settings } = useQuery<Settings>({ queryKey: ["pay-settings"], queryFn: () => api(`/api/payroll/settings`) });
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState({ periodStart: "", periodEnd: "", payDate: "" });
  const [busy, setBusy] = React.useState(false);

  function start() {
    if (!settings) return;
    // Default to the last complete period: that's the one normally being paid.
    const cur = periodFor(todayLocal(), settings.frequency, settings.anchor);
    const prev = shiftPeriod(cur, -1);
    setForm({ periodStart: prev.start, periodEnd: prev.end, payDate: addDays(prev.end, 3) });
    setOpen(true);
  }
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    let id = "";
    const ok = await act(async () => { id = (await api<{ id: string }>(`/api/pay-runs`, { method: "POST", body: JSON.stringify(form) })).id; }, "Draft pay run created");
    setBusy(false);
    if (ok) router.push(`/payroll/${id}`);
  }

  const cols: Col<RunRow>[] = [
    { h: "Run", c: (r) => <Link href={`/payroll/${r.id}`} className="num font-medium hover:underline">#{r.number}</Link> },
    { h: "Period", c: (r) => <span className="num whitespace-nowrap text-[13px]">{dmy(r.periodStart)} – {dmy(r.periodEnd)}</span> },
    { h: "Pay date", c: (r) => <span className="num text-[13px]">{dmy(r.payDate)}</span> },
    { h: "Guards", c: (r) => <span className="num">{r.people.length}</span>, className: "text-right" },
    { h: "Hours", c: (r) => <span className="num">{r.totals.hours.toFixed(2)}</span>, className: "text-right" },
    { h: "Gross", c: (r) => <span className="num">{money(r.totals.gross)}</span>, className: "text-right" },
    { h: "Super", c: (r) => <span className="num">{money(r.totals.super)}</span>, className: "text-right" },
    { h: "Status", c: (r) => <Pill tone={r.status === "FINALISED" ? "green" : "grey"}>{r.status === "FINALISED" ? "Finalised" : "Draft"}</Pill> },
    { h: "Sent to", c: (r) => <span className="text-xs text-muted-foreground">{r.exportedTo ?? "—"}</span> },
  ];

  return (
    <>
      <div className="mb-3 flex justify-end"><Button onClick={start} disabled={!settings}><Plus className="h-4 w-4" /> New pay run</Button></div>
      {<DataTable loading={isLoading} cols={cols} rows={runs} onRow={(r) => router.push(`/payroll/${r.id}`)} empty="No pay runs yet. Approve some timesheets, then create one." />}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form onSubmit={create} className="space-y-3">
            <DialogHeader>
              <DialogTitle>New pay run</DialogTitle>
              <DialogDescription>Includes every approved timesheet in the period that hasn&apos;t been paid. Unapproved ones wait for a later run.</DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="pr-s">Period start</Label><Input id="pr-s" type="date" required value={form.periodStart} onChange={(e) => setForm((f) => ({ ...f, periodStart: e.target.value }))} /></div>
              <div className="space-y-1"><Label htmlFor="pr-e">Period end</Label><Input id="pr-e" type="date" required value={form.periodEnd} onChange={(e) => setForm((f) => ({ ...f, periodEnd: e.target.value }))} /></div>
              <div className="space-y-1"><Label htmlFor="pr-p">Pay date</Label><Input id="pr-p" type="date" required value={form.payDate} onChange={(e) => setForm((f) => ({ ...f, payDate: e.target.value }))} /></div>
            </div>
            <DialogFooter className="dialog-footer-sticky">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={busy}>{busy ? "Calculating…" : "Create draft"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

const RATE_KEYS = RATE_CATEGORIES;

function Rules() {
  const qc = useQueryClient();
  const act = useAct();
  const { data: session } = useSession();
  const owner = session?.user?.role === "OWNER";
  const { data } = useQuery<Settings>({ queryKey: ["pay-settings"], queryFn: () => api(`/api/payroll/settings`) });
  const { data: vers } = useQuery<Versions>({ queryKey: ["rule-sets"], queryFn: () => api(`/api/payroll/rule-sets`) });
  const [selected, setSelected] = React.useState<string | null>(null);
  const [r, setR] = React.useState<Settings | null>(null);
  const version = vers?.versions.find((v) => v.id === (selected ?? vers.currentId)) ?? vers?.versions[0];
  React.useEffect(() => { if (data && version) setR({ ...data, rules: version.rules }); }, [data, version?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!r || !vers || !version) return <p className="text-muted-foreground">Loading…</p>;
  const editable = owner && version.status === "DRAFT";
  const set = (patch: Partial<PayRules>) => setR((x) => x && { ...x, rules: { ...x.rules, ...patch } });
  const setRate = (table: "permanent" | "casual", k: keyof RateTable, v: string) =>
    setR((x) => x && { ...x, rules: { ...x.rules, [table]: { ...x.rules[table], [k]: Number(v) } } });
  const save = () => act(async () => {
    await api(`/api/payroll/settings`, { method: "PUT", body: JSON.stringify({ frequency: r.frequency, anchor: r.anchor }) });
    if (editable) await api(`/api/payroll/rule-sets/${version.id}`, { method: "POST", body: JSON.stringify({ action: "save", rules: r.rules }) });
    await qc.invalidateQueries({ queryKey: ["pay-settings"] });
    await qc.invalidateQueries({ queryKey: ["rule-sets"] });
  }, editable ? "Draft saved" : "Pay period saved", editable ? "It isn't used for pay until an owner approves it." : undefined);
  const versionAct = (body: Record<string, unknown>, ok: string, desc?: string) => act(async () => {
    await api(`/api/payroll/rule-sets/${version.id}`, { method: "POST", body: JSON.stringify(body) });
    await qc.invalidateQueries({ queryKey: ["rule-sets"] }); await qc.invalidateQueries({ queryKey: ["pay-settings"] });
  }, ok, desc);
  const newVersion = async () => {
    const effectiveFrom = window.prompt("New rules apply to shifts from (yyyy-mm-dd). Usually 1 July, when Fair Work updates award rates.", `${new Date().getFullYear() + (new Date().getMonth() >= 6 ? 1 : 0)}-07-01`);
    if (!effectiveFrom) return;
    const source = window.prompt("Where do the new rates come from? (e.g. Fair Work pay guide MA000016, published …)") ?? "";
    let id = "";
    if (await act(async () => { id = (await api<{ id: string }>(`/api/payroll/rule-sets`, { method: "POST", body: JSON.stringify({ name: `Rules from ${effectiveFrom.split("-").reverse().join("/")}`, effectiveFrom, source: source || undefined, copyFrom: version.id }) })).id; await qc.invalidateQueries({ queryKey: ["rule-sets"] }); }, "Draft version started", "Edit the rates below, then ask another owner to approve it.")) setSelected(id);
  };
  const num = (id: string, label: string, value: number, onChange: (v: number) => void, step = "0.5", hint?: string) => (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="number" step={step} value={value} disabled={!editable} onChange={(e) => onChange(Number(e.target.value))} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );

  return (
    <div className="space-y-4">
      {!owner && <p className="notice-warn rounded-md border px-3 py-2 text-sm">Only an owner can change pay rules.</p>}
      <Panel title="Versions">
        <p className="mb-3 text-[13px] text-muted-foreground">
          Each shift is paid under the approved version in force on its date. New rates start as a draft; an owner approves them before payroll uses them{vers.owners > 1 ? ", and it must be a different owner from the one who wrote them" : ""}. Approved versions can&apos;t be edited.
        </p>
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground"><tr><th className="h-9 px-3 font-medium">Version</th><th className="px-3 font-medium">Applies from</th><th className="px-3 font-medium">Status</th><th className="px-3 font-medium">Written by</th><th className="px-3 font-medium">Approved by</th></tr></thead>
            <tbody>
              {vers.versions.map((v) => (
                <tr key={v.id} className={cn("h-11 cursor-pointer border-t hover:bg-muted/40", v.id === version.id && "bg-primary/[0.05]")} onClick={() => setSelected(v.id)}>
                  <td className="px-3"><span className="font-medium">{v.name}</span>{v.source && <div className="truncate text-[12px] text-muted-foreground">{v.source}</div>}</td>
                  <td className="num px-3">{v.effectiveFrom === "2000-01-01" ? "Start" : v.effectiveFrom.split("-").reverse().join("/")}</td>
                  <td className="px-3">{v.id === vers.currentId ? <Pill tone="green">In force today</Pill> : <Pill tone={v.status === "DRAFT" ? "amber" : v.status === "APPROVED" ? "blue" : "grey"}>{v.status === "DRAFT" ? "Draft" : v.status === "APPROVED" ? (v.effectiveFrom > todayLocal() ? "Approved, upcoming" : "Approved, superseded") : "Retired"}</Pill>}</td>
                  <td className="px-3 text-muted-foreground">{v.createdBy}</td>
                  <td className="px-3 text-muted-foreground">{v.approvedBy ? `${v.approvedBy}, ${new Date(v.approvedAt!).toLocaleDateString("en-AU")}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {owner && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={newVersion}><Plus className="h-4 w-4" /> New version from this one</Button>
            {version.status === "DRAFT" && <Button size="sm" onClick={async () => { await save(); await versionAct({ action: "approve" }, "Version approved", "Pay runs for shifts from its date use these rules. Recalculate any draft pay runs."); }}>Approve</Button>}
            {version.status === "DRAFT" && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => versionAct({ action: "retire" }, "Draft deleted").then(() => setSelected(null))}>Delete draft</Button>}
            {version.status === "APPROVED" && version.id !== vers.currentId && <Button size="sm" variant="ghost" onClick={() => versionAct({ action: "retire" }, "Version retired")}>Retire</Button>}
          </div>
        )}
        <p className="mt-2 text-[12px] text-muted-foreground">Showing: <span className="font-medium text-foreground">{version.name}</span>{editable ? " (draft, editable)" : " (read only)"}.</p>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Pay period">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="pf">Frequency</Label>
              <Select id="pf" value={r.frequency} disabled={!owner} onChange={(e) => setR({ ...r, frequency: e.target.value as Settings["frequency"] })}>
                <option value="WEEKLY">Weekly</option><option value="FORTNIGHTLY">Fortnightly</option>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="pa">A period started on</Label>
              <Input id="pa" type="date" value={r.anchor} disabled={!owner} onChange={(e) => setR({ ...r, anchor: e.target.value })} />
            </div>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Times are worked out in {r.tz}. Change the timezone in Settings.</p>
        </Panel>
        <Panel title="Hours and super">
          <div className="grid grid-cols-2 gap-3">
            {num("sr", "Super guarantee (%)", r.rules.superRate, (v) => set({ superRate: v }), "0.5", "12% from 1 July 2025")}
            <div />
            <div className="space-y-1"><Label htmlFor="ns">Night rate from</Label><TimeInput id="ns" required value={r.rules.nightStart} disabled={!editable} onChange={(v) => set({ nightStart: v })} /></div>
            <div className="space-y-1"><Label htmlFor="ne">Night rate until</Label><TimeInput id="ne" required value={r.rules.nightEnd} after={r.rules.nightStart} disabled={!editable} onChange={(v) => set({ nightEnd: v })} /></div>
            {num("do", "Overtime after (hours per shift)", r.rules.dailyOtHours, (v) => set({ dailyOtHours: v }), "0.5", "Award: 10, or 12 by agreement")}
            {num("wo", "Overtime after (hours per week)", r.rules.weeklyOtHours, (v) => set({ weeklyOtHours: v }), "0.5")}
            {num("mec", "Minimum engagement, casuals (hours)", r.rules.minEngagementCasual, (v) => set({ minEngagementCasual: v }), "0.5", "Shorter shifts are topped up at the ordinary rate. Check against the award.")}
            {num("mep", "Minimum engagement, part-time (hours)", r.rules.minEngagementPartTime, (v) => set({ minEngagementPartTime: v }), "0.5", "0 turns it off.")}
            {num("mb", "Minimum break between shifts (hours)", r.rules.minBreakHours, (v) => set({ minBreakHours: v }), "0.5", "Award: 8. A shift starting sooner is paid at the short-break rate. 0 turns it off.")}
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={r.rules.weeklyOtCasual} disabled={!editable} onChange={(e) => set({ weeklyOtCasual: e.target.checked })} /> Apply the weekly limit to casuals too
          </label>
        </Panel>
      </div>
      <Panel title="Rates, as a multiple of the guard's base rate">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr><th className="py-1.5">Hours worked</th><th className="py-1.5">Full-time / part-time</th><th className="py-1.5">Casual (25% loading, except overtime)</th></tr>
            </thead>
            <tbody>
              {RATE_KEYS.map((k) => (
                <tr key={k} className="border-t">
                  <td className="py-2 pr-3">{CATEGORY_LABEL[k]}</td>
                  {(["permanent", "casual"] as const).map((t) => (
                    <td key={t} className="py-2 pr-3">
                      <div className="flex items-center gap-2">
                        <Input className="h-8 w-24 num" type="number" step="0.001" min="0" max="10" aria-label={`${CATEGORY_LABEL[k]} ${t}`} value={r.rules[t][k]} disabled={!editable} onChange={(e) => setRate(t, k, e.target.value)} />
                        <span className="num text-xs text-muted-foreground">{Math.round(r.rules[t][k] * 1000) / 10}%</span>
                        {r.rules[t][k] !== r.defaults[t][k] && <span className="text-xs text-warning">default {Math.round(r.defaults[t][k] * 1000) / 10}%</span>}
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Defaults match the Fair Work pay guide for the Security Services Industry Award (MA000016). Casuals get the 25% loading on ordinary, night, weekend and public holiday hours but not on overtime.
          Permanent night work applies to guards marked as permanent night workers. The short-break rate pays the whole shift that starts too soon (public holiday hours keep their higher rate); gaps under an hour count as one stretch of work, and you can waive it on a timesheet. Check the rates against the current pay guide each 1 July.
        </p>
      </Panel>
      <AllowancesPanel list={r.rules.allowances} defaults={r.defaults.allowances} owner={editable} onChange={(allowances) => set({ allowances })} />
      {owner && <div className="flex justify-end"><Button onClick={save}>{editable ? "Save draft" : "Save pay period"}</Button></div>}
    </div>
  );
}

function AllowancesPanel({ list, defaults, owner, onChange }: { list: AllowanceRule[]; defaults: AllowanceRule[]; owner: boolean; onChange: (l: AllowanceRule[]) => void }) {
  const upd = (i: number, patch: Partial<AllowanceRule>) => onChange(list.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const missing = defaults.filter((d) => !list.some((a) => a.code === d.code));
  const add = () => {
    let n = list.length + 1;
    while (list.some((a) => a.code === `CUSTOM_${n}`)) n++;
    onChange([...list, { code: `CUSTOM_${n}`, name: "New allowance", amount: 0, unit: "SHIFT", weeklyCap: null, superable: true }]);
  };
  return (
    <Panel title="Allowances">
      <p className="mb-3 text-xs text-muted-foreground">
        Per shift, per hour and per week allowances can be set on a guard (Guards → edit) or a site (Sites → edit) and are then paid automatically. Any allowance can be claimed on a timesheet with a quantity: meals, kilometres, broken shifts.
        Weekly caps apply per Monday–Sunday week. Amounts default to the pay guide (effective 1 July 2024); update them each 1 July.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
            <tr><th className="py-1.5">Allowance</th><th className="py-1.5">Amount</th><th className="py-1.5">Paid</th><th className="py-1.5">Weekly cap</th><th className="py-1.5">Super</th><th /></tr>
          </thead>
          <tbody>
            {list.map((a, i) => {
              const d = defaults.find((x) => x.code === a.code);
              return (
                <tr key={a.code} className="border-t">
                  <td className="py-2 pr-3">
                    <Input className="h-8" aria-label="Allowance name" value={a.name} disabled={!owner} onChange={(e) => upd(i, { name: e.target.value })} />
                    <span className="num text-[11px] text-muted-foreground">{a.code}</span>
                  </td>
                  <td className="py-2 pr-3">
                    <Input className="num h-8 w-24" type="number" step="0.01" min="0" aria-label={`${a.name} amount`} value={a.amount} disabled={!owner} onChange={(e) => upd(i, { amount: Number(e.target.value) })} />
                    {d && d.amount !== a.amount && <span className="block text-[11px] text-warning">default {money(d.amount)}</span>}
                  </td>
                  <td className="py-2 pr-3">
                    <Select className="h-8" aria-label={`${a.name} unit`} value={a.unit} disabled={!owner} onChange={(e) => upd(i, { unit: e.target.value as AllowanceRule["unit"] })}>
                      {ALLOWANCE_UNITS.map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}
                    </Select>
                  </td>
                  <td className="py-2 pr-3">
                    <Input className="num h-8 w-24" type="number" step="0.01" min="0" placeholder="None" aria-label={`${a.name} weekly cap`} value={a.weeklyCap ?? ""} disabled={!owner} onChange={(e) => upd(i, { weeklyCap: e.target.value === "" ? null : Number(e.target.value) })} />
                  </td>
                  <td className="py-2 pr-3">
                    <input type="checkbox" aria-label={`${a.name} counts for super`} checked={a.superable} disabled={!owner} onChange={(e) => upd(i, { superable: e.target.checked })} />
                  </td>
                  <td className="py-2 text-right">
                    {owner && <Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label={`Remove ${a.name}`} onClick={() => onChange(list.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {owner && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={add}><Plus className="h-4 w-4" /> Add allowance</Button>
          {missing.length > 0 && <Button size="sm" variant="ghost" onClick={() => onChange([...list, ...missing])}>Restore {missing.length} pay guide allowance{missing.length === 1 ? "" : "s"}</Button>}
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">Super: untick for reimbursements (meals, vehicle km), which aren&apos;t ordinary time earnings.</p>
    </Panel>
  );
}

function Holidays() {
  const qc = useQueryClient();
  const act = useAct();
  const { data } = useQuery<HolidayResp>({ queryKey: ["holidays"], queryFn: () => api(`/api/payroll/holidays`) });
  const list = data?.holidays ?? [];
  const [preset, setPreset] = React.useState<string>("IN_USE");
  const [fromTime, setFromTime] = React.useState("");
  const [only, setOnly] = React.useState("");
  const [date, setDate] = React.useState("");
  const [name, setName] = React.useState("");
  const [state, setState] = React.useState("ALL");
  const refresh = () => qc.invalidateQueries({ queryKey: ["holidays"] });
  const year = new Date().getFullYear().toString();
  const shown = list.filter((h) => h.date >= `${year}-01-01` && (!only || h.state === only || h.state === "ALL"));
  const addPreset = async () => {
    let r: { added: number; skipped: number } | null = null;
    if (await act(async () => { r = await api(`/api/payroll/holidays`, { method: "POST", body: JSON.stringify({ preset }) }); }, "Holidays added")) refresh();
    return r;
  };
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-2">
      <div className="flex items-center gap-2 text-[13px]">
        <Label htmlFor="hfilter" className="text-muted-foreground">Show</Label>
        <select id="hfilter" className="h-8 rounded-md border bg-background px-2 text-[13px]" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="">All states</option>
          {AU_STATES.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <span className="text-muted-foreground">{shown.length} holiday{shown.length === 1 ? "" : "s"}</span>
      </div>
      <DataTable
        cols={[
          { h: "Date", c: (h) => <span className="num">{dmy(h.date)}</span> },
          { h: "Day", c: (h) => new Date(`${h.date}T00:00:00Z`).toLocaleDateString("en-AU", { weekday: "long", timeZone: "UTC" }) },
          { h: "Holiday", c: (h) => <>{h.name}{h.fromTime && <span className="ml-1.5 text-[12px] text-muted-foreground">from {h.fromTime}</span>}</> },
          { h: "Applies to", c: (h) => (h.state === "ALL" ? <span className="text-muted-foreground">All locations</span> : <Pill tone="grey">{h.state}</Pill>) },
          { h: "", className: "text-right", c: (h) => <Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label={`Remove ${h.name}`} onClick={async () => { if (await act(() => api(`/api/payroll/holidays?id=${h.id}`, { method: "DELETE" }), "Holiday removed")) refresh(); }}><Trash2 className="h-3.5 w-3.5" /></Button> },
        ]}
        rows={shown}
        empty="No public holidays set. Hours on a public holiday are paid at the normal day rate until you add them."
      />
      </div>
      <div className="space-y-4">
        <Panel title="Official holidays">
          <p className="text-sm text-muted-foreground">Adds the 2026 and 2027 statewide public holidays from each state government&apos;s published list, including part-day holidays (Christmas Eve and New Year&apos;s Eve evenings in SA and NT, Christmas Eve evening in QLD). Regional show days and local holidays aren&apos;t included.</p>
          <div className="mt-3 space-y-1">
            <Label htmlFor="hp">Add for</Label>
            <select id="hp" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={preset} onChange={(e) => setPreset(e.target.value)}>
              <option value="IN_USE">States you work in ({data?.statesInUse.join(", ") ?? "…"})</option>
              {AU_STATES.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            {preset !== "IN_USE" && HOLIDAY_NOTES[preset as keyof typeof HOLIDAY_NOTES] && <p className="text-xs text-muted-foreground">{HOLIDAY_NOTES[preset as keyof typeof HOLIDAY_NOTES]}</p>}
          </div>
          <Button className="mt-3 w-full" variant="outline" onClick={addPreset}>Add 2026–27 holidays</Button>
          <p className="mt-2 text-xs text-muted-foreground">Already-added dates are skipped. Each holiday only applies to locations in its state.</p>
        </Panel>
        <Panel title="Add a holiday">
          <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (await act(() => api(`/api/payroll/holidays`, { method: "POST", body: JSON.stringify({ date, name, state, fromTime: fromTime || null }) }), "Holiday added")) { setDate(""); setName(""); setFromTime(""); refresh(); } }}>
            <div className="space-y-1"><Label htmlFor="hd">Date</Label><Input id="hd" type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="hn">Name</Label><Input id="hn" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Local show day" /></div>
            <div className="space-y-1">
              <Label htmlFor="hs">Applies to</Label>
              <select id="hs" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={state} onChange={(e) => setState(e.target.value)}>
                <option value="ALL">All locations</option>
                {AU_STATES.map((s) => <option key={s} value={s}>Locations in {s}</option>)}
              </select>
              <p className="text-xs text-muted-foreground">For other states, copy the dates from the state government&apos;s official public holiday list.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="hf">Starts at (part-day only)</Label>
              <TimeInput id="hf" value={fromTime} onChange={setFromTime} placeholder="Whole day" />
              <p className="text-xs text-muted-foreground">Leave blank for the whole day.</p>
            </div>
            <Button type="submit" className="w-full">Add holiday</Button>
          </form>
        </Panel>
      </div>
    </div>
  );
}
