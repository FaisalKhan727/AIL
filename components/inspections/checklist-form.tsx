"use client";
// The checklist itself, shared by the staff app (a supervisor on a phone) and
// the console's "New inspection" dialog. Big tap targets, one item per card.
import * as React from "react";
import { Camera, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { fileToDataUrl } from "@/lib/file-to-dataurl";
import { MAX_PHOTOS, itemFailed, scoreInspection, type Answers, type TemplateItem } from "@/lib/inspections";
import { Pill } from "@/components/ops/kit";

export interface ChecklistValue {
  answers: Answers;
  /** Follow-up text per failed item id. */
  followUps: Record<string, string>;
  notes: string;
  photos: { dataUrl: string; itemId?: string | null }[];
}

export const emptyChecklist = (): ChecklistValue => ({ answers: {}, followUps: {}, notes: "", photos: [] });

const RESULT_TONE = { PASS: "green", ATTENTION: "amber", FAIL: "red" } as const;
export const RESULT_LABEL = { PASS: "Pass", ATTENTION: "Needs attention", FAIL: "Fail" } as const;

export function ResultPill({ result }: { result: string }) {
  const r = (result in RESULT_TONE ? result : "ATTENTION") as keyof typeof RESULT_TONE;
  return <Pill tone={RESULT_TONE[r]}>{RESULT_LABEL[r]}</Pill>;
}

function Choice({ active, tone, onClick, children, label }: { active: boolean; tone: "pass" | "fail" | "na" | "score"; onClick: () => void; children: React.ReactNode; label: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "h-11 min-w-0 flex-1 rounded-md border text-[14px] font-medium transition-colors",
        !active && "bg-background text-muted-foreground hover:text-foreground",
        active && tone === "pass" && "border-success bg-success/10 text-success",
        active && tone === "fail" && "border-destructive bg-destructive/10 text-destructive",
        active && (tone === "na" || tone === "score") && "border-primary bg-primary/10 text-primary",
      )}
    >
      {children}
    </button>
  );
}

export function ChecklistForm({ items, value, onChange, idPrefix = "ck", stickyTop = "top-0" }: { items: TemplateItem[]; value: ChecklistValue; onChange: (v: ChecklistValue) => void; idPrefix?: string; /** Where the score bar sticks (below a fixed header). */ stickyTop?: string }) {
  const { toast } = useToast();
  const setAnswer = (id: string, v: string | number | null) => onChange({ ...value, answers: { ...value.answers, [id]: { value: v } } });
  const live = scoreInspection(items, value.answers);
  const answeredCount = items.filter((i) => { const a = value.answers[i.id]; return a && a.value !== null && a.value !== ""; }).length;

  return (
    <div className="space-y-3">
      <div className={cn("sticky z-10 -mx-1 flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-[13px]", stickyTop)} data-testid="live-score">
        <span className="text-muted-foreground"><span className="num">{answeredCount}</span> of <span className="num">{items.length}</span> answered</span>
        <span className="flex items-center gap-2"><span className="num font-semibold">{live.score}%</span><ResultPill result={live.result} /></span>
      </div>
      <ol className="space-y-2.5">
        {items.map((it, idx) => {
          const a = value.answers[it.id];
          const failed = itemFailed(it, a);
          return (
            <li key={it.id} className={cn("rounded-lg border bg-card p-3", failed && "border-destructive/50")} data-testid={`item-${it.id}`}>
              <div className="mb-2 flex items-start gap-2 text-[14px] leading-snug">
                <span className="num text-muted-foreground">{idx + 1}.</span>
                <span className="flex-1">{it.text}{!it.required && <span className="text-muted-foreground"> (optional)</span>}</span>
                {it.critical && <Pill tone="red">Critical</Pill>}
              </div>
              {it.kind === "PASS_FAIL" && (
                <div className="flex gap-2">
                  <Choice tone="pass" label={`Pass: ${it.text}`} active={a?.value === "PASS"} onClick={() => setAnswer(it.id, "PASS")}>Pass</Choice>
                  <Choice tone="fail" label={`Fail: ${it.text}`} active={a?.value === "FAIL"} onClick={() => setAnswer(it.id, "FAIL")}>Fail</Choice>
                  <Choice tone="na" label={`Not applicable: ${it.text}`} active={a?.value === "NA"} onClick={() => setAnswer(it.id, "NA")}>N/A</Choice>
                </div>
              )}
              {it.kind === "SCORE_1_5" && (
                <div className="flex gap-1.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Choice key={n} tone={n <= 2 && a?.value === n ? "fail" : "score"} label={`Score ${n}: ${it.text}`} active={a?.value === n} onClick={() => setAnswer(it.id, n)}>
                      <span className="num">{n}</span>
                    </Choice>
                  ))}
                </div>
              )}
              {it.kind === "TEXT" && (
                <Textarea id={`${idPrefix}-${it.id}`} aria-label={it.text} rows={2} value={typeof a?.value === "string" ? a.value : ""} onChange={(e) => setAnswer(it.id, e.target.value)} />
              )}
              {failed && (
                <Input
                  className="mt-2"
                  aria-label={`Follow-up for ${it.text}`}
                  placeholder="Follow-up action (optional), e.g. replace radio battery"
                  value={value.followUps[it.id] ?? ""}
                  onChange={(e) => onChange({ ...value, followUps: { ...value.followUps, [it.id]: e.target.value } })}
                />
              )}
            </li>
          );
        })}
      </ol>

      <div className="space-y-1">
        <label htmlFor={`${idPrefix}-notes`} className="text-[13px] font-medium">Notes</label>
        <Textarea id={`${idPrefix}-notes`} rows={3} value={value.notes} onChange={(e) => onChange({ ...value, notes: e.target.value })} placeholder="Anything else the office or the client should know" />
      </div>

      <div>
        <div className="mb-1.5 text-[13px] font-medium">Photos <span className="num font-normal text-muted-foreground">{value.photos.length}/{MAX_PHOTOS}</span></div>
        <div className="grid grid-cols-3 gap-2">
          {value.photos.map((p, i) => (
            <div key={i} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.dataUrl} alt={`Inspection photo ${i + 1}`} className="aspect-square w-full rounded-md border object-cover" />
              <button type="button" aria-label={`Remove photo ${i + 1}`} className="absolute right-1 top-1 rounded bg-background/90 p-1" onClick={() => onChange({ ...value, photos: value.photos.filter((_, j) => j !== i) })}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          {value.photos.length < MAX_PHOTOS && (
            <label className="flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-input text-[12px] text-muted-foreground">
              <Camera className="h-5 w-5" />
              Add photo
              <input type="file" accept="image/jpeg,image/png,image/webp,image/*" className="sr-only" data-testid="photo-input" onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                try {
                  if (!f.type.startsWith("image/")) throw new Error("Use a photo (JPG, PNG or WebP).");
                  const { dataUrl } = await fileToDataUrl(f);
                  onChange({ ...value, photos: [...value.photos, { dataUrl }] });
                } catch (err) { toast({ title: "Couldn't use that photo", description: err instanceof Error ? err.message : "", variant: "error" }); }
              }} />
            </label>
          )}
        </div>
      </div>
    </div>
  );
}

/** The follow-ups typed against failed items, as actions for the API. */
export function followUpActions(items: TemplateItem[], v: ChecklistValue) {
  return items
    .filter((i) => itemFailed(i, v.answers[i.id]) && (v.followUps[i.id] ?? "").trim().length >= 2)
    .map((i) => ({ text: v.followUps[i.id].trim(), itemId: i.id }));
}
