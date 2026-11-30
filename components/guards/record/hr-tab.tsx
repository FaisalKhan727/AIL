"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Paperclip, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { Panel, Pill } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { todayLocal } from "@/lib/date";
import { NOTE_KINDS, WARNING_LEVELS, type LeaveBalanceResult } from "@/lib/hr";
import { LeaveBalanceTiles, auDateTime, auDay } from "./shared";
import { UploadDialog, type DocRow } from "./documents-tab";
import type { EmergencyContactRow } from "./types";

interface HrData {
  employmentType: string; payrollRef: string | null;
  startDate: string | null; endDate: string | null; positionTitle: string | null; awardClassification: string | null;
  standardHours: number | null; probationEndDate: string | null; reportingManagerId: string | null; workLocationIds: string[];
  dateOfBirth: string | null; address: string | null; personalEmail: string | null;
  rightToWork: string | null; visaType: string | null; visaExpiry: string | null;
  paperwork: { key: string; label: string; hint?: string; receivedAt: string | null; recordedBy: string | null }[];
  options: { admins: { id: string; name: string; role: string }[]; sites: { id: string; name: string }[] };
}

const s = (v: string | null | undefined) => v ?? "";

function L({ id, label, children, hint }: { id: string; label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-[12px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function DetailsForm({ guardId, d, onSaved }: { guardId: string; d: HrData; onSaved: (n: HrData) => void }) {
  const { toast } = useToast();
  const init = React.useCallback(() => ({
    startDate: s(d.startDate), endDate: s(d.endDate), positionTitle: s(d.positionTitle), employmentType: d.employmentType,
    awardClassification: s(d.awardClassification), standardHours: d.standardHours == null ? "" : String(d.standardHours),
    probationEndDate: s(d.probationEndDate), reportingManagerId: s(d.reportingManagerId), workLocationIds: d.workLocationIds,
    payrollRef: s(d.payrollRef), dateOfBirth: s(d.dateOfBirth), address: s(d.address), personalEmail: s(d.personalEmail),
    rightToWork: s(d.rightToWork), visaType: s(d.visaType), visaExpiry: s(d.visaExpiry),
  }), [d]);
  const [f, setF] = React.useState(init);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setF(init()); }, [init]);
  const set = (k: keyof ReturnType<typeof init>) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const nul = (v: string) => (v.trim() ? v.trim() : null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const n = await api<HrData>(`/api/guards/${guardId}/hr`, {
        method: "PATCH",
        body: JSON.stringify({
          startDate: nul(f.startDate), endDate: nul(f.endDate), positionTitle: nul(f.positionTitle), employmentType: f.employmentType,
          awardClassification: nul(f.awardClassification), standardHours: f.standardHours === "" ? null : Number(f.standardHours),
          probationEndDate: nul(f.probationEndDate), reportingManagerId: nul(f.reportingManagerId), workLocationIds: f.workLocationIds,
          payrollRef: nul(f.payrollRef), dateOfBirth: nul(f.dateOfBirth), address: nul(f.address), personalEmail: nul(f.personalEmail) ?? "",
          rightToWork: nul(f.rightToWork), visaType: f.rightToWork === "VISA" ? nul(f.visaType) : null, visaExpiry: f.rightToWork === "VISA" ? nul(f.visaExpiry) : null,
        }),
      });
      onSaved(n);
      toast({ title: "HR details saved", variant: "success" });
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <Panel title="Employment details">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <L id="hr-position" label="Position / role title"><Input id="hr-position" value={f.positionTitle} onChange={set("positionTitle")} placeholder="e.g. Security officer" /></L>
          <L id="hr-type" label="Employment type"><Select id="hr-type" value={f.employmentType} onChange={set("employmentType")}><option value="CASUAL">Casual</option><option value="PART_TIME">Part-time</option><option value="FULL_TIME">Full-time</option></Select></L>
          <L id="hr-hours" label="Standard hours per week"><Input id="hr-hours" type="number" min={0} max={80} step="0.5" value={f.standardHours} onChange={set("standardHours")} placeholder="38" /></L>
          <L id="hr-start" label="Start date"><Input id="hr-start" type="date" value={f.startDate} onChange={set("startDate")} /></L>
          <L id="hr-probation" label="Probation ends"><Input id="hr-probation" type="date" value={f.probationEndDate} onChange={set("probationEndDate")} /></L>
          <L id="hr-end" label="End date"><Input id="hr-end" type="date" value={f.endDate} onChange={set("endDate")} /></L>
          <L id="hr-award" label="Award classification / level" hint="Free text, e.g. as written in their contract. Check the applicable award or agreement; Vigilo doesn't set classifications or rates.">
            <Input id="hr-award" value={f.awardClassification} onChange={set("awardClassification")} />
          </L>
          <L id="hr-manager" label="Reporting manager">
            <Select id="hr-manager" value={f.reportingManagerId} onChange={set("reportingManagerId")}>
              <option value="">Not set</option>
              {d.options.admins.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </L>
          <L id="hr-payroll" label="Payroll ref"><Input id="hr-payroll" value={f.payrollRef} onChange={set("payrollRef")} /></L>
        </div>
        <div className="mt-3">
          <div className="mb-1 text-[12px] font-medium text-muted-foreground">Work locations</div>
          {d.options.sites.length === 0 ? <p className="text-[13px] text-muted-foreground">No locations yet.</p> : (
            <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1.5 overflow-y-auto text-[13px]">
              {d.options.sites.map((site) => (
                <label key={site.id} className="flex items-center gap-1.5">
                  <input type="checkbox" className="h-4 w-4" checked={f.workLocationIds.includes(site.id)} onChange={(e) => setF((x) => ({ ...x, workLocationIds: e.target.checked ? [...x.workLocationIds, site.id] : x.workLocationIds.filter((i) => i !== site.id) }))} />
                  {site.name}
                </label>
              ))}
            </div>
          )}
        </div>
      </Panel>

      <Panel title="Personal details">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <L id="hr-dob" label="Date of birth"><Input id="hr-dob" type="date" value={f.dateOfBirth} onChange={set("dateOfBirth")} /></L>
          <L id="hr-email" label="Personal email"><Input id="hr-email" type="email" value={f.personalEmail} onChange={set("personalEmail")} /></L>
          <L id="hr-rtw" label="Right to work">
            <Select id="hr-rtw" value={f.rightToWork} onChange={set("rightToWork")}>
              <option value="">Not recorded</option><option value="CITIZEN">Australian citizen</option><option value="PERMANENT_RESIDENT">Permanent resident</option><option value="VISA">Visa holder</option>
            </Select>
          </L>
          <L id="hr-address" label="Address"><Textarea id="hr-address" rows={2} value={f.address} onChange={set("address")} /></L>
          {f.rightToWork === "VISA" && <L id="hr-visa" label="Visa type / subclass"><Input id="hr-visa" value={f.visaType} onChange={set("visaType")} placeholder="e.g. Subclass 500" /></L>}
          {f.rightToWork === "VISA" && <L id="hr-visa-exp" label="Visa expiry" hint="The employee and your alert phones are texted 60, 30 and 14 days before, and on the day."><Input id="hr-visa-exp" type="date" value={f.visaExpiry} onChange={set("visaExpiry")} /></L>}
        </div>
        <p className="mt-3 text-[12px] text-muted-foreground">Tax file numbers and bank account details are never stored in Vigilo. Record below only that the forms were received; keep the numbers in payroll.</p>
      </Panel>
      <div className="flex justify-end"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save HR details"}</Button></div>
    </form>
  );
}

function Paperwork({ guardId, d, onSaved }: { guardId: string; d: HrData; onSaved: (n: HrData) => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  async function setDate(key: string, value: string | null) {
    setBusy(key);
    try {
      onSaved(await api<HrData>(`/api/guards/${guardId}/hr`, { method: "PATCH", body: JSON.stringify({ paperwork: { [key]: value } }) }));
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Panel title="Onboarding paperwork">
      <ul className="divide-y text-[13px]">
        {d.paperwork.map((p) => (
          <li key={p.key} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between" data-testid={`paper-${p.key}`}>
            <span className="min-w-0">
              <span className="flex items-center gap-2 font-medium">{p.receivedAt ? <Pill tone="green">Done</Pill> : <Pill tone="grey">To do</Pill>}{p.label}</span>
              {p.receivedAt ? <span className="block text-[12px] text-muted-foreground">{auDay(p.receivedAt)}{p.recordedBy ? ` · recorded by ${p.recordedBy}` : ""}</span> : p.hint ? <span className="block text-[12px] text-muted-foreground">{p.hint}</span> : null}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <Input aria-label={`${p.label} date`} type="date" className="h-8 w-[9.5rem]" value={p.receivedAt ?? ""} disabled={busy === p.key} onChange={(e) => setDate(p.key, e.target.value || null)} />
              {!p.receivedAt && <Button size="sm" variant="outline" disabled={busy === p.key} onClick={() => setDate(p.key, todayLocal())}>Today</Button>}
              {p.receivedAt && <Button size="sm" variant="ghost" disabled={busy === p.key} onClick={() => setDate(p.key, null)}>Clear</Button>}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function EmergencyContactsEditor({ endpoint, queryKey }: { endpoint: string; queryKey: unknown[] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<{ contacts: EmergencyContactRow[] }>({ queryKey, queryFn: () => api(endpoint) });
  const [rows, setRows] = React.useState<{ name: string; relationship: string; phone: string; email: string }[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (q.data) setRows(q.data.contacts.map((c) => ({ name: c.name, relationship: c.relationship ?? "", phone: c.phone, email: c.email ?? "" })));
  }, [q.data]);
  if (!rows) return <Skeleton rows={2} />;
  const upd = (i: number, k: "name" | "relationship" | "phone" | "email", v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function save() {
    setBusy(true);
    try {
      await api(endpoint, { method: "PUT", body: JSON.stringify({ contacts: rows!.filter((r) => r.name.trim() || r.phone.trim()) }) });
      toast({ title: "Emergency contacts saved", variant: "success" });
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["guard-record"] });
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      {rows.length === 0 && <p className="text-[13px] text-muted-foreground">No emergency contacts yet.</p>}
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-1 gap-2 rounded-md border p-3 sm:grid-cols-[1fr_9rem_10rem_auto]">
          <Input aria-label="Contact name" placeholder="Name" value={r.name} onChange={(e) => upd(i, "name", e.target.value)} />
          <Input aria-label="Relationship" placeholder="Relationship" value={r.relationship} onChange={(e) => upd(i, "relationship", e.target.value)} />
          <Input aria-label="Contact phone" placeholder="Phone" type="tel" value={r.phone} onChange={(e) => upd(i, "phone", e.target.value)} />
          <Button type="button" variant="ghost" size="sm" aria-label="Remove contact" className="text-destructive" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {rows.length < 5 && <Button type="button" size="sm" variant="outline" onClick={() => setRows([...rows, { name: "", relationship: "", phone: "", email: "" }])}><Plus className="h-4 w-4" /> Add contact</Button>}
        <Button type="button" size="sm" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save contacts"}</Button>
      </div>
    </div>
  );
}

interface ChecklistItem { id: string; key: string; label: string; dueAt: string | null; completedAt: string | null; completedBy: string | null; note: string | null }
interface Checklists { onboarding: { started: boolean; progress: { done: number; total: number; overdue: number }; items: ChecklistItem[] }; offboarding: Checklists["onboarding"] }

function Checklist({ guardId, kind, data, onChanged }: { guardId: string; kind: "ONBOARDING" | "OFFBOARDING"; data: Checklists["onboarding"]; onChanged: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const today = todayLocal();
  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    try { await fn(); onChanged(); } catch (err) { toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" }); } finally { setBusy(null); }
  }
  const title = kind === "ONBOARDING" ? "Onboarding" : "Offboarding";
  return (
    <Panel
      title={`${title}${data.started ? ` · ${data.progress.done}/${data.progress.total}` : ""}`}
      action={!data.started ? <Button size="sm" variant="outline" disabled={busy === "start"} onClick={() => run("start", () => api(`/api/guards/${guardId}/checklists`, { method: "POST", body: JSON.stringify({ kind }) }))}>Start {title.toLowerCase()}</Button> : data.progress.overdue ? <Pill tone="red">{data.progress.overdue} overdue</Pill> : undefined}
    >
      {!data.started ? (
        <p className="text-[13px] text-muted-foreground">{kind === "ONBOARDING" ? "Not started. New employees get it automatically." : "Starts automatically when the employee is deactivated."} Items come from the company template in HR settings.</p>
      ) : (
        <ul className="divide-y text-[13px]" data-testid={`checklist-${kind}`}>
          {data.items.map((i) => (
            <li key={i.id} className="flex items-start gap-3 py-2">
              <input
                type="checkbox" className="mt-0.5 h-4 w-4" aria-label={i.label} checked={Boolean(i.completedAt)} disabled={busy === i.id}
                onChange={(e) => run(i.id, () => api(`/api/hr/checklist-items/${i.id}`, { method: "PATCH", body: JSON.stringify({ done: e.target.checked }) }))}
              />
              <span className="min-w-0 flex-1">
                <span className={i.completedAt ? "text-muted-foreground line-through" : "font-medium"}>{i.label}</span>
                <span className="block text-[12px] text-muted-foreground">
                  {i.completedAt ? `Done ${auDateTime(i.completedAt)}${i.completedBy ? ` · ${i.completedBy}` : ""}` : i.dueAt ? <span className={i.dueAt < today ? "text-destructive" : undefined}>Due {auDay(i.dueAt)}</span> : "No due date"}
                </span>
              </span>
              {!i.completedAt && (
                <Input aria-label={`${i.label} due date`} type="date" className="h-8 w-[9.5rem]" value={i.dueAt ?? ""} disabled={busy === i.id}
                  onChange={(e) => run(i.id, () => api(`/api/hr/checklist-items/${i.id}`, { method: "PATCH", body: JSON.stringify({ dueAt: e.target.value || null }) }))} />
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

interface Note { id: string; kind: string; level: string | null; date: string; title: string; body: string | null; createdBy: string; createdAt: string; document: { id: string; title: string } | null }

function Notes({ guardId }: { guardId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<{ notes: Note[] }>({ queryKey: ["guard-notes", guardId], queryFn: () => api(`/api/guards/${guardId}/notes`) });
  const empty = { kind: "NOTE", level: "VERBAL", date: todayLocal(), title: "", body: "" };
  const [f, setF] = React.useState(empty);
  const [doc, setDoc] = React.useState<DocRow | null>(null);
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["guard-notes", guardId] });

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/guards/${guardId}/notes`, { method: "POST", body: JSON.stringify({ kind: f.kind, level: f.kind === "WARNING" ? f.level : null, date: f.date, title: f.title, body: f.body || null, documentId: doc?.id ?? null }) });
      toast({ title: "Saved", variant: "success" });
      setF(empty); setDoc(null); setAdding(false);
      refresh();
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }
  async function remove(n: Note) {
    if (!confirm(`Delete this ${n.kind.toLowerCase()}? The deletion is recorded in the audit log.`)) return;
    try { await api(`/api/hr/notes/${n.id}`, { method: "DELETE" }); refresh(); } catch (err) { toast({ title: "Couldn't delete", description: err instanceof Error ? err.message : "", variant: "error" }); }
  }
  const kindLabel = (n: Note) => (n.kind === "WARNING" ? WARNING_LEVELS.find((w) => w.key === n.level)?.label ?? "Warning" : NOTE_KINDS.find((k) => k.key === n.kind)?.label ?? n.kind);

  return (
    <Panel title="Performance and conduct" action={!adding ? <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add</Button> : undefined}>
      {adding && (
        <form onSubmit={add} className="mb-4 space-y-3 rounded-md border p-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <L id="note-kind" label="Type"><Select id="note-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{NOTE_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</Select></L>
            {f.kind === "WARNING" && <L id="note-level" label="Level"><Select id="note-level" value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}>{WARNING_LEVELS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</Select></L>}
            <L id="note-date" label="Date"><Input id="note-date" type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></L>
          </div>
          <L id="note-title" label="Title"><Input id="note-title" required maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></L>
          <L id="note-body" label="Details"><Textarea id="note-body" rows={3} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></L>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Button type="button" size="sm" variant="outline" onClick={() => setUploadOpen(true)}><Paperclip className="h-4 w-4" /> {doc ? "Replace attachment" : "Attach letter"}</Button>
            {doc && <span className="text-muted-foreground">{doc.title}</span>}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => { setAdding(false); setF(empty); setDoc(null); }}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      )}
      {!q.data ? <Skeleton rows={2} /> : q.data.notes.length === 0 ? <p className="text-[13px] text-muted-foreground">No notes, commendations or warnings.</p> : (
        <ul className="divide-y text-[13px]" data-testid="hr-notes">
          {q.data.notes.map((n) => (
            <li key={n.id} className="flex items-start gap-3 py-2.5">
              <Pill tone={n.kind === "WARNING" ? (n.level === "FINAL" ? "crit" : "red") : n.kind === "COMMENDATION" ? "green" : "grey"}>{kindLabel(n)}</Pill>
              <span className="min-w-0 flex-1">
                <span className="font-medium">{n.title}</span>
                {n.body && <span className="block whitespace-pre-wrap text-muted-foreground">{n.body}</span>}
                <span className="block text-[12px] text-muted-foreground">{auDay(n.date)} · {n.createdBy}{n.document && <> · <a className="text-primary hover:underline" href={`/api/hr/documents/${n.document.id}/file`} target="_blank" rel="noreferrer">{n.document.title}</a></>}</span>
              </span>
              <Button size="sm" variant="ghost" aria-label="Delete note" className="text-destructive" onClick={() => remove(n)}><Trash2 className="h-3.5 w-3.5" /></Button>
            </li>
          ))}
        </ul>
      )}
      <UploadDialog guardId={guardId} open={uploadOpen} onOpenChange={setUploadOpen} defaultCategory={f.kind === "WARNING" ? "WARNING" : "OTHER"} onUploaded={(d) => { setDoc(d); qc.invalidateQueries({ queryKey: ["guard-documents", guardId] }); }} />
    </Panel>
  );
}

function LeaveBalances({ guardId }: { guardId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<{ enabled: boolean; accrueFromHours: boolean; balances: LeaveBalanceResult[]; nesNote: string; employmentType: string }>({ queryKey: ["guard-leave-balances", guardId], queryFn: () => api(`/api/guards/${guardId}/leave-balances`) });
  const [f, setF] = React.useState({ annual: "", personal: "", asAt: todayLocal() });
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!q.data) return;
    const a = q.data.balances.find((b) => b.type === "ANNUAL"), p = q.data.balances.find((b) => b.type === "PERSONAL");
    setF({ annual: a?.opening == null ? "" : String(a.opening), personal: p?.opening == null ? "" : String(p.opening), asAt: a?.asAt ?? p?.asAt ?? todayLocal() });
  }, [q.data]);
  if (!q.data) return <Skeleton rows={2} />;
  const casual = q.data.employmentType === "CASUAL";
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const v = (x: string) => (x.trim() === "" ? null : { hours: Number(x), asAt: f.asAt });
      await api(`/api/guards/${guardId}/leave-balances`, { method: "PUT", body: JSON.stringify({ ANNUAL: v(f.annual), PERSONAL: v(f.personal) }) });
      toast({ title: "Opening balances saved", variant: "success" });
      qc.invalidateQueries({ queryKey: ["guard-leave-balances", guardId] });
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="Leave balances (estimate)">
      {!q.data.enabled && <p className="mb-3 text-[13px] text-muted-foreground">Balances aren&apos;t shown to staff until an owner turns them on in HR settings.</p>}
      <LeaveBalanceTiles balances={q.data.balances} />
      {!casual && (
        <form onSubmit={save} className="mt-3 grid grid-cols-1 items-end gap-3 sm:grid-cols-4">
          <L id="lb-annual" label="Annual opening (hours)"><Input id="lb-annual" type="number" step="0.01" value={f.annual} onChange={(e) => setF({ ...f, annual: e.target.value })} /></L>
          <L id="lb-personal" label="Personal opening (hours)"><Input id="lb-personal" type="number" step="0.01" value={f.personal} onChange={(e) => setF({ ...f, personal: e.target.value })} /></L>
          <L id="lb-asat" label="As at"><Input id="lb-asat" type="date" required value={f.asAt} onChange={(e) => setF({ ...f, asAt: e.target.value })} /></L>
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save balances"}</Button>
        </form>
      )}
      <p className="mt-3 text-[12px] text-muted-foreground">{q.data.nesNote}{q.data.accrueFromHours ? " Accrual uses approved timesheet hours up to the standard week." : ""}</p>
    </Panel>
  );
}

export function HrTab({ guardId }: { guardId: string }) {
  const qc = useQueryClient();
  const q = useQuery<HrData>({ queryKey: ["guard-hr", guardId], queryFn: () => api(`/api/guards/${guardId}/hr`) });
  const cl = useQuery<Checklists>({ queryKey: ["guard-checklists", guardId], queryFn: () => api(`/api/guards/${guardId}/checklists`) });
  const onSaved = (n: HrData) => {
    qc.setQueryData(["guard-hr", guardId], n);
    qc.invalidateQueries({ queryKey: ["guard-checklists", guardId] });
    qc.invalidateQueries({ queryKey: ["guard-record", guardId] });
    qc.invalidateQueries({ queryKey: ["guard", guardId] });
  };
  const checklistsChanged = () => { qc.invalidateQueries({ queryKey: ["guard-checklists", guardId] }); qc.invalidateQueries({ queryKey: ["guard-record", guardId] }); };
  if (q.isError) return <ErrorState message={q.error instanceof Error ? q.error.message : undefined} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton rows={6} />;
  return (
    <div className="space-y-4">
      <DetailsForm guardId={guardId} d={q.data} onSaved={onSaved} />
      <Panel title="Emergency contacts"><EmergencyContactsEditor endpoint={`/api/guards/${guardId}/emergency-contacts`} queryKey={["guard-emergency", guardId]} /></Panel>
      <Paperwork guardId={guardId} d={q.data} onSaved={onSaved} />
      {cl.data ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Checklist guardId={guardId} kind="ONBOARDING" data={cl.data.onboarding} onChanged={checklistsChanged} />
          <Checklist guardId={guardId} kind="OFFBOARDING" data={cl.data.offboarding} onChanged={checklistsChanged} />
        </div>
      ) : <Skeleton rows={3} />}
      <Notes guardId={guardId} />
      <LeaveBalances guardId={guardId} />
    </div>
  );
}
