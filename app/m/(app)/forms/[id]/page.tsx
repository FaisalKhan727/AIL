"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LocateFixed } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateTimeInput, TimeInput } from "@/components/ui/time-input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { BackLink, PhotoInput } from "@/components/field-ops/guard-site";
import { SignaturePad } from "@/components/field-ops/signature-pad";
import { getPosition } from "@/components/guard-app/shift-bits";
import { newOpId, sendOrQueue } from "@/lib/field-ops/offline-queue";
import { validateAnswers, type FormField } from "@/lib/field-ops/forms";
import type { GuardForms } from "@/components/field-ops/guard-site";

type Val = string | number | boolean | string[] | { lat: number; lng: number; accuracy?: number | null } | null;

function FieldInput({ f, value, onChange }: { f: FormField; value: Val; onChange: (v: Val) => void }) {
  const id = `f-${f.id}`;
  switch (f.type) {
    case "text": return <Input id={id} className="h-11" value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value)} maxLength={500} />;
    case "textarea": return <Textarea id={id} rows={4} value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value)} maxLength={5000} />;
    case "number": return <Input id={id} className="h-11" type="number" inputMode="decimal" min={f.min ?? undefined} max={f.max ?? undefined} value={value === null || value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
    case "date": return <Input id={id} className="h-11" type="date" value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value || null)} />;
    case "time": return <TimeInput id={id} inputClassName="h-11" value={(value as string) ?? ""} onChange={(v) => onChange(v || null)} />;
    case "datetime": return <DateTimeInput id={id} value={(value as string) ?? ""} onChange={(v) => onChange(v || null)} />;
    case "yesno":
      return (
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby={`${id}-label`}>
          {[true, false].map((b) => (
            <button key={String(b)} type="button" role="radio" aria-checked={value === b} onClick={() => onChange(b)} data-testid={`${id}-${b ? "yes" : "no"}`}
              className={cn("h-11 rounded-md border text-sm font-medium", value === b ? (b ? "border-success bg-success/10 text-success" : "border-destructive bg-destructive/10 text-destructive") : "bg-card")}>
              {b ? "Yes" : "No"}
            </button>
          ))}
        </div>
      );
    case "choice":
      if (f.multiple) {
        const cur = Array.isArray(value) ? value : [];
        return (
          <div className="space-y-1.5">
            {(f.options ?? []).map((o) => (
              <label key={o} className="flex min-h-[44px] items-center gap-2 rounded-md border bg-card px-3 text-sm">
                <input type="checkbox" checked={cur.includes(o)} onChange={(e) => onChange(e.target.checked ? [...cur, o] : cur.filter((x) => x !== o))} /> {o}
              </label>
            ))}
          </div>
        );
      }
      return (
        <Select id={id} className="h-11" value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Choose…</option>
          {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
      );
    case "photo": return <PhotoInput value={(value as string) ?? null} onChange={onChange} testId={`${id}-file`} />;
    case "signature": return <SignaturePad value={(value as string) ?? null} onChange={onChange} testId={`${id}-pad`} />;
    case "location": {
      const v = value as { lat: number; lng: number } | null;
      return (
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" className="h-11" onClick={async () => { const p = await getPosition(); if (p) onChange({ lat: p.lat, lng: p.lng, accuracy: p.accuracy }); }} data-testid={`${id}-locate`}>
            <LocateFixed className="h-4 w-4" /> {v ? "Update location" : "Use my location"}
          </Button>
          {v && <span className="num text-xs text-muted-foreground">{v.lat.toFixed(5)}, {v.lng.toFixed(5)}</span>}
        </div>
      );
    }
    default: return null;
  }
}

function Filler({ id }: { id: string }) {
  const site = useSearchParams().get("site");
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<GuardForms>({ queryKey: ["m-forms"], queryFn: () => api(`/api/m/forms`) });
  const form = data?.forms.find((f) => f.id === id);
  const [answers, setAnswers] = React.useState<Record<string, Val>>({});
  const [siteId, setSiteId] = React.useState<string>(site ?? "");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [savedOffline, setSavedOffline] = React.useState(false);

  React.useEffect(() => {
    if (!siteId && data && form) {
      const allowed = data.sites.filter((s) => !form.siteIds.length || form.siteIds.includes(s.id));
      setSiteId((allowed.find((s) => s.onShift) ?? allowed[0])?.id ?? "");
    }
  }, [data, form, siteId]);

  if (!data) return <p className="text-muted-foreground">Loading…</p>;
  if (!form) return <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">This form isn&apos;t available.</p>;
  const sites = data.sites.filter((s) => !form.siteIds.length || form.siteIds.includes(s.id));
  if (savedOffline) {
    return (
      <div className="space-y-4" data-testid="form-saved-offline">
        <h1 className="font-display text-2xl font-bold">{form.name}</h1>
        <p className="rounded-lg border border-warning/40 bg-warning/10 p-3.5 text-sm">Saved on this phone. It will send by itself when you&apos;re back online; you don&apos;t need to fill it in again.</p>
        <Button variant="outline" className="h-12 w-full" onClick={() => { setAnswers({}); setSavedOffline(false); }}>Fill in another</Button>
        <BackLink href={`/m/forms${site ? `?site=${site}` : ""}`} label="Forms" />
      </div>
    );
  }

  async function submit() {
    const { problems } = validateAnswers(form!.fields, answers as Record<string, unknown>);
    if (problems.length) { setProblem(problems[0]); return; }
    if (form!.siteIds.length && !siteId) { setProblem("Choose the location this form is for."); return; }
    setProblem(null);
    setBusy(true);
    try {
      const fix = await getPosition();
      const r = await sendOrQueue({
        kind: "form", url: "/api/m/forms", label: form!.name,
        body: { clientOpId: newOpId(), templateId: form!.id, siteId: siteId || null, submittedAt: new Date().toISOString(), answers, lat: fix?.lat ?? null, lng: fix?.lng ?? null },
      });
      toast({ title: r.queued ? "Form saved on this phone" : "Form submitted", description: r.queued ? "It will send when you're back online." : form!.name, variant: "success" });
      qc.invalidateQueries({ queryKey: ["m-site"] });
      // Offline: stay here (the list may not load without a connection).
      if (r.queued) setSavedOffline(true);
      else router.push(`/m/forms${site ? `?site=${site}` : ""}`);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "This form couldn't be sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <BackLink href={`/m/forms${site ? `?site=${site}` : ""}`} label="Forms" />
      <div>
        <h1 className="font-display text-2xl font-bold">{form.name}</h1>
        {form.description && <p className="mt-1 text-sm text-muted-foreground">{form.description}</p>}
      </div>
      {sites.length > 0 && (
        <label className="block text-sm">
          <span className="mb-1 block font-medium">Location</span>
          <Select className="h-11" value={siteId} onChange={(e) => setSiteId(e.target.value)} data-testid="form-site">
            {!form.siteIds.length && <option value="">Not for a location</option>}
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </label>
      )}
      {form.fields.map((f) => f.type === "heading" ? (
        <h2 key={f.id} className="pt-2 text-base font-semibold">{f.label}</h2>
      ) : (
        <div key={f.id} className="space-y-1.5">
          <label htmlFor={`f-${f.id}`} id={`f-${f.id}-label`} className="block text-sm font-medium">{f.label}{f.required && <span className="text-destructive"> *</span>}</label>
          {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
          <FieldInput f={f} value={answers[f.id] ?? null} onChange={(v) => setAnswers((a) => ({ ...a, [f.id]: v }))} />
        </div>
      ))}
      {problem && <p className="notice-danger rounded-md border p-2.5 text-sm" role="alert" data-testid="form-problem">{problem}</p>}
      <Button className="h-12 w-full text-base" disabled={busy} onClick={submit} data-testid="form-submit">{busy ? "Sending…" : "Submit"}</Button>
    </div>
  );
}

export default function FormFillPage({ params }: { params: { id: string } }) {
  return <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}><Filler id={params.id} /></React.Suspense>;
}
