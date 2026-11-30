"use client";
// Live safety board: open panic alerts (acknowledge / resolve), welfare checks
// due and overdue, and missed checks waiting for a follow-up note. Used on
// Live operations and the Lone worker safety page.
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Phone, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { fmtTime } from "@/lib/date";
import { cn } from "@/lib/utils";
import { Pill, useAct } from "@/components/ops/kit";
import { PromptDialog, type PromptSpec } from "@/components/ops/prompt-dialog";

export interface Board {
  at: string;
  panics: { id: string; status: string; guardName: string; phone: string | null; siteName: string | null; triggeredAt: string; lastSeenAt: string; presses: number; map: string | null; accuracyM: number | null; note: string | null; acknowledgedAt: string | null; acknowledgedBy: string | null; resolvedAt: string | null; resolvedBy: string | null; notifiedTo: string | null; incidentId: string | null; incidentRef: number | null }[];
  welfare: { shiftId: string; guardId: string; guardName: string; phone: string; siteName: string; dueAt: string; stage: "UPCOMING" | "DUE" | "REMIND" | "ESCALATE"; intervalMins: number; lastCheckAt: string | null; minutesLate: number }[];
  missed: { id: string; guardName: string; phone: string | null; siteName: string; dueAt: string; escalatedAt: string | null; escalatedTo: string | null; checkedAt: string | null }[];
  counts: { activePanics: number; openPanics: number; tracked: number; overdue: number; escalated: number; missedUnresolved: number };
}

export function useSafetyBoard(enabled = true) {
  return useQuery<Board>({ queryKey: ["safety-board"], queryFn: () => api(`/api/safety/board`), refetchInterval: 15_000, refetchIntervalInBackground: true, enabled, retry: false });
}

const STAGE: Record<Board["welfare"][number]["stage"], [string, "grey" | "amber" | "red" | "crit"]> = {
  UPCOMING: ["Due", "grey"], DUE: ["Due now", "amber"], REMIND: ["Overdue, reminded", "red"], ESCALATE: ["Missed, escalated", "crit"],
};

export function SafetyBoard({ compact = false }: { compact?: boolean }) {
  const { data, isError } = useSafetyBoard();
  const qc = useQueryClient();
  const act = useAct();
  const [prompt, setPrompt] = React.useState<PromptSpec | null>(null);
  if (isError || !data) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: ["safety-board"] });
  const openPanics = data.panics.filter((p) => p.status !== "RESOLVED");
  const due = data.welfare.filter((w) => !compact || w.stage !== "UPCOMING");
  if (compact && !openPanics.length && !due.length && !data.missed.length && !data.counts.tracked) return null;

  return (
    <section className="mb-6" data-testid="safety-board">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-section">Lone worker safety</h2>
        <span className="text-[12px] text-muted-foreground">{data.counts.tracked} on welfare checks · {data.counts.overdue} overdue{compact && <> · <Link href="/safety" className="hover:text-foreground hover:underline">Open safety</Link></>}</span>
      </div>

      {openPanics.map((p) => (
        <div key={p.id} className={cn("mb-2 rounded-lg border p-3.5 text-[13px]", p.status === "ACTIVE" ? "alarm-critical" : "border-warning/50 bg-warning/[0.06]")} data-testid="panic-row">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <ShieldAlert className={cn("h-5 w-5", p.status === "ACTIVE" ? "text-red-800" : "text-warning")} />
            <span className="font-semibold">{p.status === "ACTIVE" ? "Panic alert" : "Panic alert, acknowledged"}: {p.guardName}</span>
            <span className="text-muted-foreground">{p.siteName ?? "No current shift"} · {fmtTime(p.triggeredAt)}{p.presses > 1 ? ` · pressed ${p.presses} times` : ""}</span>
            <span className="ml-auto flex flex-wrap gap-1">
              {p.phone && <Button size="sm" variant="outline" asChild><a href={`tel:${p.phone}`}><Phone /> Call</a></Button>}
              {p.map && <Button size="sm" variant="outline" asChild><a href={p.map} target="_blank" rel="noreferrer"><MapPin /> Map</a></Button>}
              {p.incidentId && <Button size="sm" variant="ghost" asChild><Link href="/incidents">INC-{p.incidentRef}</Link></Button>}
              {p.status === "ACTIVE" && <Button size="sm" variant="destructive" data-testid="panic-ack" onClick={() => act(async () => { await api(`/api/safety/panics/${p.id}`, { method: "POST", body: JSON.stringify({ action: "acknowledge" }) }); refresh(); }, "Acknowledged", `${p.guardName} is told help is on the way.`)}>Acknowledge</Button>}
              <Button size="sm" variant="outline" data-testid="panic-resolve" onClick={() => setPrompt({ title: "Resolve panic alert", description: `What happened with ${p.guardName}?`, placeholder: "e.g. Called, guard safe, police attended", confirm: "Resolve", required: true, onSubmit: (note) => act(async () => { await api(`/api/safety/panics/${p.id}`, { method: "POST", body: JSON.stringify({ action: "resolve", note }) }); refresh(); }, "Resolved") })}>Resolve</Button>
            </span>
          </div>
          <div className="mt-1 text-[12px] text-muted-foreground">
            {p.acknowledgedAt ? `Acknowledged by ${p.acknowledgedBy} at ${fmtTime(p.acknowledgedAt)}. ` : "Not acknowledged yet. "}
            {p.map ? `Location shared${p.accuracyM ? ` (±${Math.round(p.accuracyM)} m)` : ""}. ` : "No location shared. "}
            {p.notifiedTo ? `Alerted: ${p.notifiedTo}.` : ""}{p.note ? ` Note: ${p.note}` : ""}
          </div>
        </div>
      ))}

      {(due.length > 0 || !compact) && (
        <div className="divide-y rounded-lg border bg-card">
          {due.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">{data.counts.tracked ? "Every welfare check is up to date." : "Nobody on shift is on welfare checks. Turn them on for lone-worker locations below."}</p>}
          {due.map((w) => (
            <div key={w.shiftId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]" data-testid="welfare-row">
              <Pill tone={STAGE[w.stage][1]} className="w-36 justify-center">{STAGE[w.stage][0]}</Pill>
              <div className="min-w-[12rem] flex-1"><span className="font-medium">{w.guardName}</span><span className="text-muted-foreground"> · {w.siteName} · every {w.intervalMins} min</span></div>
              <div className="num text-[12px] text-muted-foreground">{w.stage === "UPCOMING" ? `due ${fmtTime(w.dueAt)}` : `due ${fmtTime(w.dueAt)} · ${w.minutesLate} min late`}{w.lastCheckAt ? ` · last OK ${fmtTime(w.lastCheckAt)}` : ""}</div>
              <Button size="sm" variant="outline" asChild><a href={`tel:${w.phone}`}><Phone /> Call</a></Button>
            </div>
          ))}
        </div>
      )}

      {data.missed.length > 0 && (
        <div className="mt-2 divide-y rounded-lg border bg-card">
          {data.missed.map((m) => (
            <div key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]" data-testid="missed-row">
              <Pill tone="red" className="w-36 justify-center">Follow-up needed</Pill>
              <div className="min-w-[12rem] flex-1"><span className="font-medium">{m.guardName}</span><span className="text-muted-foreground"> · {m.siteName} · missed check due {fmtTime(m.dueAt)}{m.checkedAt ? `, checked in late ${fmtTime(m.checkedAt)}` : ""}</span></div>
              {m.escalatedTo && <div className="text-[12px] text-muted-foreground">Alerted: {m.escalatedTo}</div>}
              <span className="flex gap-1">
                {m.phone && <Button size="sm" variant="outline" asChild><a href={`tel:${m.phone}`}><Phone /> Call</a></Button>}
                <Button size="sm" variant="outline" data-testid="missed-resolve" onClick={() => setPrompt({ title: "Record the follow-up", description: `How was ${m.guardName}'s missed check followed up?`, placeholder: "e.g. Called at 02:14, all OK, phone was in the car", confirm: "Save", required: true, onSubmit: (note) => act(async () => { await api(`/api/safety/welfare/${m.id}`, { method: "POST", body: JSON.stringify({ note }) }); refresh(); }, "Follow-up recorded") })}>Followed up</Button>
              </span>
            </div>
          ))}
        </div>
      )}
      <PromptDialog spec={prompt} onClose={() => setPrompt(null)} />
    </section>
  );
}
