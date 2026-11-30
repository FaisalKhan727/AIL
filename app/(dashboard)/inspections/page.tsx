"use client";
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Copy, FileBarChart, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtDateTime } from "@/lib/date";
import { cn } from "@/lib/utils";
import { ITEM_KINDS, ITEM_KIND_LABEL, RESULTS, parseItems, validateAnswers, type Answers, type TemplateItem } from "@/lib/inspections";
import { newOpId } from "@/lib/inspections-queue";
import { DataTable, Panel, Pill, Stat, Tabs, auDate, useAct, type Col } from "@/components/ops/kit";
import { ChecklistForm, RESULT_LABEL, ResultPill, emptyChecklist, followUpActions, type ChecklistValue } from "@/components/inspections/checklist-form";

interface Row {
  id: string; siteId: string; siteName: string; templateName: string; inspectorName: string; viaApp: boolean; offline: boolean; guardName: string | null;
  startedAt: string; completedAt: string; score: number; result: string; criticalFailed: boolean; notified: boolean; photos: number; openActions: number; overdueActions: number;
}
interface ListResp {
  from: string; to: string; today: string;
  inspections: Row[];
  sites: { id: string; name: string }[];
  guards: { id: string; name: string }[];
  onDuty: { shiftId: string; siteId: string; guardId: string; name: string }[];
  templates: { id: string; name: string; active: boolean; builtin: boolean; items: unknown; updatedAt: string }[];
}
interface Detail {
  id: string; siteName: string; templateName: string; inspectorName: string; viaApp: boolean; offline: boolean; guardName: string | null;
  startedAt: string; completedAt: string; score: number; result: string; criticalFailed: boolean; notes: string | null; lat: number | null; lng: number | null; notifiedAt: string | null;
  items: (TemplateItem & { label: string; failed: boolean })[];
  photos: { id: string; url: string; size: number }[];
  actions: ActionRow[];
}
interface ActionRow { id: string; text: string; assignee: string | null; dueDate: string | null; status: string; doneAt: string | null; doneBy: string | null; overdue: boolean }
interface ActionsResp { today: string; actions: (ActionRow & { inspectionId: string; siteName: string; templateName: string; inspectedAt: string; result: string })[] }
interface TemplateRow { id: string; name: string; active: boolean; builtin: boolean; items: TemplateItem[]; used: number; updatedAt: string }

type Tab = "inspections" | "actions" | "templates";

export default function InspectionsPage() {
  const params = useSearchParams();
  const [tab, setTab] = React.useState<Tab>("inspections");
  const [openId, setOpenId] = React.useState<string | null>(params.get("open"));
  const [filters, setFilters] = React.useState({ siteId: "", result: "", from: "", to: "" });
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const list = useQuery<ListResp>({ queryKey: ["inspections", qs], queryFn: () => api(`/api/inspections${qs ? `?${qs}` : ""}`) });
  const actions = useQuery<ActionsResp>({ queryKey: ["inspection-actions"], queryFn: () => api(`/api/inspection-actions`) });
  const templates = useQuery<TemplateRow[]>({ queryKey: ["inspection-templates"], queryFn: () => api(`/api/inspection-templates`), enabled: tab === "templates" });
  const [newOpen, setNewOpen] = React.useState(false);

  const rows = list.data?.inspections ?? [];
  const avg = rows.length ? Math.round(rows.reduce((n, r) => n + r.score, 0) / rows.length) : null;
  const openActions = (actions.data?.actions ?? []).filter((a) => a.status === "OPEN");

  const cols: Col<Row>[] = [
    { h: "Completed", c: (r) => <span className="num whitespace-nowrap text-xs">{fmtDateTime(r.completedAt)}</span> },
    { h: "Location", c: (r) => r.siteName },
    { h: "Checklist", c: (r) => r.templateName },
    { h: "Inspector", c: (r) => <>{r.inspectorName}<span className="text-muted-foreground">{r.viaApp ? " · app" : " · console"}{r.offline ? ", sent later" : ""}</span></> },
    { h: "Guard", c: (r) => r.guardName ?? <span className="text-muted-foreground">—</span> },
    { h: "Score", c: (r) => <span className="num">{r.score}%</span>, className: "text-right" },
    { h: "Result", c: (r) => <span className="flex items-center gap-1.5"><ResultPill result={r.result} />{r.criticalFailed && <Pill tone="crit">Critical</Pill>}</span> },
    { h: "Actions", c: (r) => r.openActions ? <span className={cn("num", r.overdueActions && "text-destructive")}>{r.openActions} open{r.overdueActions ? `, ${r.overdueActions} overdue` : ""}</span> : <span className="text-muted-foreground">—</span> },
  ];

  return (
    <>
      <PageHeader
        title="Inspections"
        description="Supervisor site inspections, follow-up actions and the checklists they use."
        actions={
          <>
            <Button asChild variant="outline"><Link href="/service-reports"><FileBarChart className="h-4 w-4" /> Service reports</Link></Button>
            <Button onClick={() => setNewOpen(true)} disabled={!list.data}><Plus className="h-4 w-4" /> New inspection</Button>
          </>
        }
      />
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "inspections", label: "Inspections", count: rows.length },
          { key: "actions", label: "Follow-ups", count: openActions.length },
          { key: "templates", label: "Checklists" },
        ]}
      />

      {tab === "inspections" && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-4">
            <Stat label="Inspections" value={rows.length} sub={list.data ? `${auDate(list.data.from)} to ${auDate(list.data.to)}` : undefined} />
            <Stat label="Average score" value={avg === null ? "—" : `${avg}%`} />
            <Stat label="Failed" value={rows.filter((r) => r.result === "FAIL").length} tone={rows.some((r) => r.result === "FAIL") ? "text-destructive" : undefined} />
            <Stat label="Open follow-ups" value={openActions.length} sub={`${openActions.filter((a) => a.overdue).length} overdue`} />
          </div>
          <div className="mb-3 flex flex-wrap items-end gap-2">
            <div className="space-y-1"><Label htmlFor="f-site">Location</Label>
              <Select id="f-site" value={filters.siteId} onChange={(e) => setFilters({ ...filters, siteId: e.target.value })}>
                <option value="">All locations</option>
                {list.data?.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </div>
            <div className="space-y-1"><Label htmlFor="f-result">Result</Label>
              <Select id="f-result" value={filters.result} onChange={(e) => setFilters({ ...filters, result: e.target.value })}>
                <option value="">Any result</option>
                {RESULTS.map((r) => <option key={r} value={r}>{RESULT_LABEL[r]}</option>)}
              </Select>
            </div>
            <div className="space-y-1"><Label htmlFor="f-from">From</Label><Input id="f-from" type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="f-to">To</Label><Input id="f-to" type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></div>
          </div>
          <DataTable loading={list.isLoading} error={list.isError} onRetry={() => list.refetch()} cols={cols} rows={rows} onRow={(r) => setOpenId(r.id)}
            empty="No inspections in this period. Supervisors do them from the staff app, or start one here." />
        </>
      )}

      {tab === "actions" && <ActionsTab data={actions.data} loading={actions.isLoading} onOpen={setOpenId} />}
      {tab === "templates" && <TemplatesTab rows={templates.data} loading={templates.isLoading} />}

      <DetailDialog id={openId} onClose={() => setOpenId(null)} />
      {list.data && <NewInspectionDialog open={newOpen} onOpenChange={setNewOpen} ctx={list.data} onDone={(id) => setOpenId(id)} />}
    </>
  );
}

// ---------------------------------------------------------------------------

function useRefreshAll() {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ["inspections"] }),
    qc.invalidateQueries({ queryKey: ["inspection"] }),
    qc.invalidateQueries({ queryKey: ["inspection-actions"] }),
    qc.invalidateQueries({ queryKey: ["inspection-templates"] }),
  ]);
}

function ActionsTab({ data, loading, onOpen }: { data?: ActionsResp; loading: boolean; onOpen: (id: string) => void }) {
  const act = useAct();
  const refresh = useRefreshAll();
  const [show, setShow] = React.useState<"OPEN" | "DONE">("OPEN");
  const rows = (data?.actions ?? []).filter((a) => a.status === show);
  const cols: Col<(typeof rows)[number]>[] = [
    { h: "Action", c: (a) => <span className="block max-w-md">{a.text}</span> },
    { h: "Location", c: (a) => <button className="text-left underline-offset-2 hover:underline" onClick={() => onOpen(a.inspectionId)}>{a.siteName}<span className="block text-xs text-muted-foreground">{a.templateName} · {auDate(a.inspectedAt)}</span></button> },
    { h: "Assignee", c: (a) => a.assignee ?? <span className="text-muted-foreground">—</span> },
    { h: "Due", c: (a) => a.dueDate ? <span className={cn("num whitespace-nowrap", a.overdue && "font-medium text-destructive")}>{auDate(a.dueDate)}{a.overdue ? " · overdue" : ""}</span> : <span className="text-muted-foreground">—</span> },
    { h: "", c: (a) => a.status === "OPEN"
      ? <Button size="sm" variant="outline" onClick={() => act(async () => { await api(`/api/inspection-actions/${a.id}`, { method: "PATCH", body: JSON.stringify({ status: "DONE" }) }); await refresh(); }, "Marked done")}>Mark done</Button>
      : <span className="text-xs text-muted-foreground">Done {a.doneAt ? fmtDateTime(a.doneAt) : ""}{a.doneBy ? ` by ${a.doneBy}` : ""}</span> },
  ];
  return (
    <>
      <div className="mb-3 flex gap-2">
        <Button size="sm" variant={show === "OPEN" ? "default" : "outline"} onClick={() => setShow("OPEN")}>Open</Button>
        <Button size="sm" variant={show === "DONE" ? "default" : "outline"} onClick={() => setShow("DONE")}>Done</Button>
      </div>
      <DataTable loading={loading} cols={cols} rows={rows} empty={show === "OPEN" ? "No open follow-ups." : "Nothing marked done yet."} />
    </>
  );
}

function DetailDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const act = useAct();
  const refresh = useRefreshAll();
  const { data } = useQuery<Detail>({ queryKey: ["inspection", id], queryFn: () => api(`/api/inspections/${id}`), enabled: Boolean(id) });
  const [form, setForm] = React.useState({ text: "", assignee: "", dueDate: "" });
  React.useEffect(() => setForm({ text: "", assignee: "", dueDate: "" }), [id]);
  const current = data && data.id === id ? data : null;

  return (
    <Dialog open={Boolean(id)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:!max-w-3xl">
        {!current ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                {current.templateName} <span className="num text-muted-foreground">{current.score}%</span> <ResultPill result={current.result} />
                {current.criticalFailed && <Pill tone="crit">Critical item failed</Pill>}
              </DialogTitle>
              <DialogDescription>
                {current.siteName} · {fmtDateTime(current.completedAt)} · by {current.inspectorName}{current.viaApp ? " in the staff app" : " in the console"}
                {current.offline ? ", saved offline and sent later" : ""}{current.guardName ? ` · guard ${current.guardName}` : ""}
                {current.notifiedAt ? " · managers texted" : ""}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-5 md:grid-cols-2">
              <ol className="space-y-1.5 text-[13px]" data-testid="detail-items">
                {current.items.map((it) => (
                  <li key={it.id} className={cn("flex items-start justify-between gap-3 border-b pb-1.5", it.failed && "text-destructive")}>
                    <span>{it.text}{it.critical && <span className="text-muted-foreground"> · critical</span>}</span>
                    <span className="shrink-0 font-medium">{it.label}</span>
                  </li>
                ))}
              </ol>
              <div className="space-y-4">
                {current.notes && <div><div className="eyebrow mb-1">Notes</div><p className="whitespace-pre-wrap text-[13px]">{current.notes}</p></div>}
                {current.photos.length > 0 && (
                  <div>
                    <div className="eyebrow mb-1">Photos</div>
                    <div className="grid grid-cols-3 gap-2">
                      {current.photos.map((p) => (
                        <a key={p.id} href={p.url} target="_blank" rel="noreferrer">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={p.url} alt="Inspection photo" className="aspect-square w-full rounded-md border object-cover" data-testid="detail-photo" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}
                {current.lat != null && current.lng != null && (
                  <a className="text-[13px] underline" href={`https://maps.google.com/?q=${current.lat},${current.lng}`} target="_blank" rel="noreferrer">Where it was submitted</a>
                )}
                <div>
                  <div className="eyebrow mb-1">Follow-up actions</div>
                  {current.actions.length === 0 && <p className="text-[13px] text-muted-foreground">None.</p>}
                  <ul className="space-y-1.5">
                    {current.actions.map((a) => (
                      <li key={a.id} className="flex items-start gap-2 text-[13px]" data-testid="detail-action">
                        <input
                          type="checkbox" className="mt-0.5" aria-label={`Done: ${a.text}`} checked={a.status === "DONE"}
                          onChange={(e) => act(async () => { await api(`/api/inspection-actions/${a.id}`, { method: "PATCH", body: JSON.stringify({ status: e.target.checked ? "DONE" : "OPEN" }) }); await refresh(); })}
                        />
                        <span className="flex-1">
                          <span className={cn(a.status === "DONE" && "text-muted-foreground line-through")}>{a.text}</span>
                          <span className="block text-xs text-muted-foreground">
                            {[a.assignee, a.dueDate ? `due ${auDate(a.dueDate)}` : null, a.overdue ? "overdue" : null, a.doneBy ? `done by ${a.doneBy}` : null].filter(Boolean).join(" · ") || "No assignee"}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <form className="mt-3 space-y-2 border-t pt-3" onSubmit={async (e) => {
                    e.preventDefault();
                    const ok = await act(async () => { await api(`/api/inspections/${current.id}/actions`, { method: "POST", body: JSON.stringify(form) }); await refresh(); }, "Follow-up added");
                    if (ok) setForm({ text: "", assignee: "", dueDate: "" });
                  }}>
                    <Input aria-label="New follow-up" placeholder="Add a follow-up action" value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} required minLength={2} />
                    <div className="flex gap-2">
                      <Input aria-label="Assignee" placeholder="Assignee" value={form.assignee} onChange={(e) => setForm({ ...form, assignee: e.target.value })} />
                      <Input aria-label="Due date" type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
                      <Button type="submit" size="sm">Add</Button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NewInspectionDialog({ open, onOpenChange, ctx, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; ctx: ListResp; onDone: (id: string) => void }) {
  const { toast } = useToast();
  const refresh = useRefreshAll();
  const active = ctx.templates.filter((t) => t.active);
  const [setup, setSetup] = React.useState({ siteId: "", templateId: "", shiftId: "" });
  const [value, setValue] = React.useState<ChecklistValue>(emptyChecklist);
  const [startedAt, setStartedAt] = React.useState(new Date().toISOString());
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setSetup({ siteId: "", templateId: active[0]?.id ?? "", shiftId: "" });
    setValue(emptyChecklist());
    setStartedAt(new Date().toISOString());
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const template = active.find((t) => t.id === setup.templateId);
  const items = template ? parseItems(template.items) : [];
  const onDuty = ctx.onDuty.filter((g) => g.siteId === setup.siteId);

  async function submit() {
    if (!template || !setup.siteId) return;
    const answers: Answers = Object.fromEntries(Object.entries(value.answers).filter(([, v]) => v.value !== null && v.value !== ""));
    const problems = validateAnswers(items, answers);
    if (problems.length) { toast({ title: "Not finished yet", description: problems[0], variant: "error" }); return; }
    const g = onDuty.find((x) => x.shiftId === setup.shiftId);
    setSaving(true);
    try {
      const r = await api<{ id: string; result: string; score: number; notified: number }>(`/api/inspections`, {
        method: "POST",
        body: JSON.stringify({
          clientOpId: newOpId(), siteId: setup.siteId, templateId: template.id, guardId: g?.guardId ?? null, shiftId: g?.shiftId ?? null,
          startedAt, completedAt: new Date().toISOString(), answers, notes: value.notes.trim() || null, photos: value.photos, actions: followUpActions(items, value),
        }),
      });
      toast({ title: `Inspection saved: ${r.score}%`, description: r.notified ? `Managers were texted (${r.notified}).` : RESULT_LABEL[r.result as keyof typeof RESULT_LABEL], variant: "success" });
      await refresh();
      onOpenChange(false);
      onDone(r.id);
    } catch (e) {
      toast({ title: "Couldn't save the inspection", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:!max-w-2xl">
        <DialogHeader>
          <DialogTitle>New inspection</DialogTitle>
          <DialogDescription>Record an inspection from the console. Supervisors can do the same from the staff app, offline too.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1"><Label htmlFor="ni-site">Location</Label>
            <Select id="ni-site" value={setup.siteId} onChange={(e) => setSetup({ ...setup, siteId: e.target.value, shiftId: "" })}>
              <option value="">Choose…</option>
              {ctx.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </div>
          <div className="space-y-1"><Label htmlFor="ni-template">Checklist</Label>
            <Select id="ni-template" value={setup.templateId} onChange={(e) => { setSetup({ ...setup, templateId: e.target.value }); setValue(emptyChecklist()); }}>
              {active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>
          <div className="space-y-1"><Label htmlFor="ni-guard">Guard on duty</Label>
            <Select id="ni-guard" value={setup.shiftId} onChange={(e) => setSetup({ ...setup, shiftId: e.target.value })} disabled={!setup.siteId}>
              <option value="">{onDuty.length ? "None" : "Nobody clocked in"}</option>
              {onDuty.map((g) => <option key={g.shiftId} value={g.shiftId}>{g.name}</option>)}
            </Select>
          </div>
        </div>
        {template && setup.siteId ? <div className="max-h-[55vh] overflow-y-auto pr-1"><ChecklistForm items={items} value={value} onChange={setValue} idPrefix="c-ck" /></div>
          : <p className="text-[13px] text-muted-foreground">Choose a location and checklist to start.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={saving || !template || !setup.siteId} onClick={submit}>{saving ? "Saving…" : "Save inspection"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Checklists (templates)
// ---------------------------------------------------------------------------

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "item";

function TemplatesTab({ rows, loading }: { rows?: TemplateRow[]; loading: boolean }) {
  const act = useAct();
  const refresh = useRefreshAll();
  const [edit, setEdit] = React.useState<TemplateRow | "new" | null>(null);
  if (loading || !rows) return <p className="text-[13px] text-muted-foreground">Loading…</p>;
  return (
    <>
      <div className="mb-3 flex justify-end"><Button onClick={() => setEdit("new")}><Plus className="h-4 w-4" /> New checklist</Button></div>
      <div className="grid gap-3 md:grid-cols-2">
        {rows.map((t) => (
          <Panel
            key={t.id}
            title={t.name}
            action={
              <span className="flex items-center gap-1.5">
                {!t.active && <Pill tone="grey">Inactive</Pill>}
                {t.builtin && <Pill tone="blue">Starter</Pill>}
                <Button size="sm" variant="outline" onClick={() => act(async () => { await api(`/api/inspection-templates`, { method: "POST", body: JSON.stringify({ copyFrom: t.id }) }); await refresh(); }, "Copied")}><Copy className="h-3.5 w-3.5" /> Copy</Button>
                <Button size="sm" variant="outline" onClick={() => setEdit(t)}>Edit</Button>
              </span>
            }
          >
            <p className="mb-2 text-[13px] text-muted-foreground"><span className="num">{t.items.length}</span> items · <span className="num">{t.items.filter((i) => i.critical).length}</span> critical · used <span className="num">{t.used}</span> times</p>
            <ul className="space-y-0.5 text-[13px]">
              {t.items.slice(0, 6).map((i) => <li key={i.id} className="truncate">{i.text}{i.critical ? <span className="text-destructive"> · critical</span> : null}</li>)}
              {t.items.length > 6 && <li className="text-muted-foreground">and {t.items.length - 6} more</li>}
            </ul>
          </Panel>
        ))}
      </div>
      <TemplateDialog value={edit} onClose={() => setEdit(null)} onSaved={refresh} />
    </>
  );
}

function TemplateDialog({ value, onClose, onSaved }: { value: TemplateRow | "new" | null; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const act = useAct();
  const [name, setName] = React.useState("");
  const [active, setActive] = React.useState(true);
  const [items, setItems] = React.useState<TemplateItem[]>([]);
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    if (!value) return;
    if (value === "new") { setName(""); setActive(true); setItems([{ id: `item-${Date.now().toString(36)}`, text: "", kind: "PASS_FAIL", required: true, critical: false }]); }
    else { setName(value.name); setActive(value.active); setItems(value.items.map((i) => ({ ...i }))); }
  }, [value]);
  const set = (idx: number, patch: Partial<TemplateItem>) => setItems((xs) => xs.map((x, i) => (i === idx ? { ...x, ...patch, ...(patch.kind === "TEXT" ? { critical: false } : {}) } : x)));
  const move = (idx: number, by: number) => setItems((xs) => { const j = idx + by; if (j < 0 || j >= xs.length) return xs; const c = [...xs]; [c[idx], c[j]] = [c[j], c[idx]]; return c; });

  async function save() {
    setSaving(true);
    const body = JSON.stringify({ name, active, items });
    const ok = await act(async () => {
      if (value === "new") await api(`/api/inspection-templates`, { method: "POST", body });
      else if (value) await api(`/api/inspection-templates/${value.id}`, { method: "PATCH", body });
      await onSaved();
    }, "Checklist saved");
    setSaving(false);
    if (ok) onClose();
  }

  return (
    <Dialog open={Boolean(value)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:!max-w-3xl">
        <DialogHeader>
          <DialogTitle>{value === "new" ? "New checklist" : "Edit checklist"}</DialogTitle>
          <DialogDescription>Past inspections keep the items they were answered against. A failed critical item fails the whole inspection.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[14rem] flex-1 space-y-1"><Label htmlFor="t-name">Name</Label><Input id="t-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <label className="flex h-9 items-center gap-2 text-[13px]"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active</label>
          </div>
          <ol className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
            {items.map((it, idx) => (
              <li key={idx} className="rounded-md border p-2">
                <div className="flex items-start gap-2">
                  <span className="num mt-2 w-5 text-[12px] text-muted-foreground">{idx + 1}</span>
                  <Textarea rows={1} aria-label={`Item ${idx + 1} text`} className="min-h-9 flex-1" value={it.text}
                    onChange={(e) => set(idx, { text: e.target.value, ...(value === "new" || !it.text ? { id: `${slug(e.target.value)}-${idx + 1}` } : {}) })} />
                  <Button type="button" size="sm" variant="ghost" aria-label="Move up" onClick={() => move(idx, -1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                  <Button type="button" size="sm" variant="ghost" aria-label="Move down" onClick={() => move(idx, 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                  <Button type="button" size="sm" variant="ghost" aria-label="Remove item" onClick={() => setItems((xs) => xs.filter((_, i) => i !== idx))}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-3 pl-7 text-[13px]">
                  <Select aria-label={`Item ${idx + 1} kind`} className="h-8 w-40" value={it.kind} onChange={(e) => set(idx, { kind: e.target.value as TemplateItem["kind"] })}>
                    {ITEM_KINDS.map((k) => <option key={k} value={k}>{ITEM_KIND_LABEL[k]}</option>)}
                  </Select>
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={it.required} onChange={(e) => set(idx, { required: e.target.checked })} /> Required</label>
                  <label className={cn("flex items-center gap-1.5", it.kind === "TEXT" && "opacity-50")}><input type="checkbox" disabled={it.kind === "TEXT"} checked={it.critical} onChange={(e) => set(idx, { critical: e.target.checked })} /> Critical</label>
                </div>
              </li>
            ))}
          </ol>
          <Button type="button" variant="outline" size="sm" onClick={() => setItems((xs) => [...xs, { id: `item-${Date.now().toString(36)}`, text: "", kind: "PASS_FAIL", required: true, critical: false }])}><Plus className="h-3.5 w-3.5" /> Add item</Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={saving} onClick={save}>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
