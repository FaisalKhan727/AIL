"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CloudOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { fmtDateTime } from "@/lib/date";
import { validateAnswers, type Answers, type TemplateItem } from "@/lib/inspections";
import { enqueueInspection, isOffline, newOpId } from "@/lib/inspections-queue";
import { ChecklistForm, ResultPill, emptyChecklist, followUpActions, type ChecklistValue } from "@/components/inspections/checklist-form";
import { useQueuedInspections } from "@/components/guard-app/inspection-sync";

interface Ctx {
  sites: { id: string; name: string; address: string; rosteredToday: boolean }[];
  templates: { id: string; name: string; items: TemplateItem[] }[];
  onDuty: { shiftId: string; siteId: string; guardId: string; name: string; clockInAt: string }[];
  recent: { id: string; siteName: string; templateName: string; completedAt: string; score: number; result: string }[];
}

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

async function load(): Promise<Ctx> {
  const res = await fetch("/api/m/inspections");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, body?.error || `Request failed (${res.status})`);
  return body as Ctx;
}

/** Best effort: a location fix for the record, never blocking the inspection. */
function locate(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(null), { timeout: 5000, maximumAge: 120_000 });
  });
}

function cleanAnswers(a: Answers): Answers {
  return Object.fromEntries(Object.entries(a).filter(([, v]) => v.value !== null && v.value !== ""));
}

export default function GuardInspections() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const queued = useQueuedInspections();
  const { data, error, isLoading } = useQuery<Ctx, HttpError>({ queryKey: ["m-inspections"], queryFn: load, retry: (n, e) => e.status !== 403 && n < 2 });
  const [setup, setSetup] = React.useState({ siteId: "", templateId: "", shiftId: "" });
  const [startedAt, setStartedAt] = React.useState<string | null>(null);
  const [value, setValue] = React.useState<ChecklistValue>(emptyChecklist);
  const [saving, setSaving] = React.useState(false);
  const [done, setDone] = React.useState<{ result: string; score: number; queued: boolean } | null>(null);
  const fix = React.useRef<Promise<{ lat: number; lng: number } | null> | null>(null);

  React.useEffect(() => {
    if (!data) return;
    setSetup((s) => ({
      siteId: s.siteId || data.sites.find((x) => x.rosteredToday)?.id || "",
      templateId: s.templateId || data.templates[0]?.id || "",
      shiftId: s.shiftId,
    }));
  }, [data]);

  if (error?.status === 403) {
    return (
      <div className="space-y-3">
        <Link href="/m/work" className="flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Tasks</Link>
        <h1 className="font-display text-2xl font-bold">Inspections</h1>
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground" data-testid="not-supervisor">Only supervisors can carry out site inspections. Ask the office if you should be one.</p>
      </div>
    );
  }
  if (error) return <p className="text-sm text-muted-foreground">{error.message}</p>;
  if (isLoading || !data) return <p className="text-muted-foreground">Loading…</p>;

  const template = data.templates.find((t) => t.id === setup.templateId) ?? null;
  const site = data.sites.find((s) => s.id === setup.siteId) ?? null;
  const onDutyHere = data.onDuty.filter((g) => g.siteId === setup.siteId);
  const chosen = onDutyHere.find((g) => g.shiftId === setup.shiftId) ?? null;

  function start() {
    setStartedAt(new Date().toISOString());
    setValue(emptyChecklist());
    setDone(null);
    fix.current = locate();
  }

  async function submit() {
    if (!template || !site || !startedAt) return;
    const answers = cleanAnswers(value.answers);
    const problems = validateAnswers(template.items, answers);
    if (problems.length) { toast({ title: "Not finished yet", description: problems[0], variant: "error" }); return; }
    setSaving(true);
    const loc = await Promise.race([fix.current ?? Promise.resolve(null), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
    const payload = {
      clientOpId: newOpId(),
      siteId: site.id, templateId: template.id,
      guardId: chosen?.guardId ?? null, shiftId: chosen?.shiftId ?? null,
      startedAt, completedAt: new Date().toISOString(),
      answers, notes: value.notes.trim() || null,
      lat: loc?.lat ?? null, lng: loc?.lng ?? null,
      photos: value.photos,
      actions: followUpActions(template.items, value),
    };
    const keep = () => {
      if (enqueueInspection({ siteName: site.name, templateName: template.name, payload })) {
        setDone({ result: "", score: 0, queued: true });
        setStartedAt(null);
      } else {
        toast({ title: "Couldn't save on this phone", description: "There isn't room for the photos. Remove some and try again, or wait for a connection.", variant: "error" });
      }
    };
    try {
      if (typeof navigator !== "undefined" && navigator.onLine === false) { keep(); return; }
      const res = await fetch("/api/m/inspections", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const body = await res.json().catch(() => ({}));
      if (res.status >= 500) { keep(); return; }
      if (!res.ok) { toast({ title: "Couldn't send the inspection", description: body?.error || "", variant: "error" }); return; }
      setDone({ result: body.result, score: body.score, queued: false });
      setStartedAt(null);
      qc.invalidateQueries({ queryKey: ["m-inspections"] });
    } catch (e) {
      if (isOffline(e)) keep();
      else toast({ title: "Couldn't send the inspection", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <Link href="/m/work" className="flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Tasks</Link>
      <h1 className="font-display text-2xl font-bold">Inspections</h1>

      {queued.length > 0 && (
        <section className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-[13px]" data-testid="queued-inspections">
          <div className="flex items-center gap-2 font-medium"><CloudOff className="h-4 w-4" /> Waiting to send</div>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">
            {queued.map((q) => <li key={q.id}><span className="text-foreground">{q.siteName}</span> · {q.templateName} · saved {fmtDateTime(q.savedAt)}</li>)}
          </ul>
        </section>
      )}

      {done && (
        <section className="rounded-lg border bg-card p-4" data-testid="inspection-done">
          {done.queued ? (
            <p className="text-[14px]">Saved on this phone. It will be sent when you&apos;re back online.</p>
          ) : (
            <div className="flex items-center justify-between gap-2 text-[14px]">
              <span>Inspection sent. Score <span className="num font-semibold">{done.score}%</span></span>
              <ResultPill result={done.result} />
            </div>
          )}
        </section>
      )}

      {!startedAt ? (
        <section className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="in-site">Location</Label>
            <Select id="in-site" value={setup.siteId} onChange={(e) => setSetup({ ...setup, siteId: e.target.value, shiftId: "" })}>
              <option value="">Choose a location…</option>
              {data.sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.rosteredToday ? " (your shift today)" : ""}</option>)}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="in-template">Checklist</Label>
            <Select id="in-template" value={setup.templateId} onChange={(e) => setSetup({ ...setup, templateId: e.target.value })}>
              {data.templates.length === 0 && <option value="">No checklists yet</option>}
              {data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="in-guard">Guard on duty (optional)</Label>
            <Select id="in-guard" value={setup.shiftId} onChange={(e) => setSetup({ ...setup, shiftId: e.target.value })} disabled={!setup.siteId}>
              <option value="">{onDutyHere.length ? "Not inspecting a particular guard" : "Nobody is clocked in here now"}</option>
              {onDutyHere.map((g) => <option key={g.shiftId} value={g.shiftId}>{g.name}</option>)}
            </Select>
          </div>
          <Button className="h-12 w-full text-base" disabled={!site || !template} onClick={start}>Start inspection</Button>
          {data.recent.length > 0 && (
            <div>
              <div className="eyebrow mb-2">Your recent inspections</div>
              <ul className="space-y-2">
                {data.recent.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 rounded-lg border bg-card p-3 text-[13px]">
                    <span className="flex-1"><span className="block font-medium">{r.siteName}</span><span className="text-muted-foreground">{r.templateName} · {fmtDateTime(r.completedAt)}</span></span>
                    <span className="num">{r.score}%</span>
                    <ResultPill result={r.result} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ) : template && site ? (
        <section className="space-y-3">
          <div className="text-[13px] text-muted-foreground"><span className="font-medium text-foreground">{site.name}</span> · {template.name}{chosen ? ` · ${chosen.name}` : ""}</div>
          <ChecklistForm items={template.items} value={value} onChange={setValue} idPrefix="m-ck" stickyTop="top-12" />
          <Button className="h-12 w-full text-base" disabled={saving} onClick={submit}>{saving ? "Sending…" : "Submit inspection"}</Button>
          <Button variant="ghost" className="w-full" onClick={() => setStartedAt(null)}>Cancel</Button>
        </section>
      ) : null}
    </div>
  );
}
