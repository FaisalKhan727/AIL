"use client";
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, FileText, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/states";
import { Panel, Pill, Stat, StatusPill, auDate, useAct } from "@/components/ops/kit";
import { MethodIcon } from "@/components/patrols/setup";
import { api } from "@/lib/fetcher";
import { fmtTime, fmtDateTime } from "@/lib/date";
import { money } from "@/lib/ops";
import { FLAG_LABELS, METHOD_LABELS, type ScanFlag, type ScanMethod } from "@/lib/patrol/rules";
import { haversineMetres } from "@/lib/attendance/geo";

interface Stop { id: string; name: string; address: string | null; method: string; siteName: string | null; zoneName: string | null; latitude: number | null; longitude: number | null }
interface Scan {
  id: string; stopId: string; stopName: string; status: string; at: string; lat: number | null; lng: number | null; accuracyM: number | null; note: string | null;
  method: string | null; flags: string[]; photoId: string | null; guardName: string | null; siteName: string | null; zoneName: string | null;
}
interface Job {
  id: string; date: string; tour: number; status: string; guardId: string | null; guardName: string | null; stopCount: number; rate: string; scanned: number; missed: number; billable: number;
  invoiceId: string | null; startedAt: string | null; completedAt: string | null; windowStart: string | null; windowEnd: string | null; enforceOrder: boolean;
  run: { id: string; code: string; name: string; client: { name: string } | null; vehicle: { code: string; rego: string } | null };
  stops: Stop[]; scans: Scan[]; alerts: { id: string; key: string; sentTo: string | null; createdAt: string }[];
}

const ALERT_LABEL: Record<string, string> = { LATE_START: "Late start", OVERDUE: "Still running after its window", MISSED: "Missed checkpoints" };
const flagTone = (f: string) => (f === "OFFLINE" ? "grey" : f === "AUTO_MISSED" ? "red" : "amber") as "grey" | "red" | "amber";

/** The scans as dots on a plain plot (no map tiles needed), numbered in scan order. */
function Track({ scans }: { scans: Scan[] }) {
  const pts = scans.filter((s) => s.lat != null && s.lng != null).sort((a, b) => a.at.localeCompare(b.at));
  if (pts.length < 2) return null;
  const lats = pts.map((p) => p.lat!);
  const lngs = pts.map((p) => p.lng!);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  const span = Math.max(maxLat - minLat, maxLng - minLng, 0.0005);
  const xy = (p: Scan) => [10 + ((p.lng! - minLng) / span) * 180, 110 - ((p.lat! - minLat) / span) * 100] as const;
  return (
    <svg viewBox="0 0 200 120" className="h-40 w-full rounded-md border bg-muted/20" role="img" aria-label="Where each scan was made">
      <polyline points={pts.map((p) => xy(p).join(",")).join(" ")} fill="none" stroke="hsl(var(--primary))" strokeOpacity={0.4} strokeWidth={1} />
      {pts.map((p, i) => { const [x, y] = xy(p); return <g key={p.id}><circle cx={x} cy={y} r={3.5} fill={p.flags.some((f) => f !== "OFFLINE") ? "hsl(var(--warning))" : "hsl(var(--primary))"} /><text x={x + 5} y={y + 3} fontSize={7} fill="currentColor">{i + 1}</text></g>; })}
    </svg>
  );
}

export default function PatrolJobPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const act = useAct();
  const job = useQuery<Job>({ queryKey: ["patrol-job", id], queryFn: () => api(`/api/patrol-jobs/${id}`), refetchInterval: (q) => (q.state.data?.status === "ACTIVE" ? 10_000 : false) });
  const guards = useQuery<{ id: string; firstName: string; lastName: string; active: boolean }[]>({ queryKey: ["guards-lite"], queryFn: () => api("/api/guards") });
  const patch = (body: Record<string, unknown>, ok: string) => act(async () => { await api(`/api/patrol-jobs/${id}`, { method: "PATCH", body: JSON.stringify(body) }); await qc.invalidateQueries({ queryKey: ["patrol-job", id] }); qc.invalidateQueries({ queryKey: ["patrol-jobs"] }); }, ok);

  if (job.isLoading) return <Skeleton rows={8} />;
  if (!job.data) return <p className="text-muted-foreground">Patrol job not found.</p>;
  const j = job.data;
  const byStop = new Map(j.scans.map((s) => [s.stopId, s]));
  const ordered = [...j.scans].filter((s) => s.status === "SCANNED").sort((a, b) => a.at.localeCompare(b.at));
  const gaps = ordered.slice(1).map((s, i) => (new Date(s.at).getTime() - new Date(ordered[i].at).getTime()) / 60_000);
  const flagged = j.scans.filter((s) => s.flags.some((f) => f !== "OFFLINE" && f !== "AUTO_MISSED")).length;

  return (
    <div className="space-y-4">
      <Link href="/patrols" className="flex w-fit items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" /> Patrols</Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-title flex flex-wrap items-center gap-2"><span className="font-mono">{j.run.code}</span> {j.run.name} <StatusPill status={j.status} /></h1>
          <p className="mt-1 text-[14px] text-muted-foreground">
            {auDate(j.date)}{j.tour > 1 ? ` · tour ${j.tour}` : ""} · {j.run.client?.name ?? "No client"} · {j.run.vehicle ? `${j.run.vehicle.code} (${j.run.vehicle.rego})` : "on foot"}
            {j.windowStart ? ` · window ${fmtTime(j.windowStart)}–${j.windowEnd ? fmtTime(j.windowEnd) : ""}` : ""}
            {j.startedAt ? ` · started ${fmtTime(j.startedAt)}` : ""}{j.completedAt ? ` · closed ${fmtTime(j.completedAt)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Guard" className="w-48" value={j.guardId ?? ""} disabled={Boolean(j.invoiceId)} onChange={(e) => patch({ guardId: e.target.value || null }, "Guard updated")}>
            <option value="">Unassigned</option>
            {(guards.data ?? []).filter((g) => g.active || g.id === j.guardId).map((g) => <option key={g.id} value={g.id}>{g.firstName} {g.lastName}</option>)}
          </Select>
          <Button asChild variant="outline"><Link href={`/patrols/runsheet/${j.id}`} target="_blank"><FileText className="h-4 w-4" /> Runsheet</Link></Button>
          {j.status === "ACTIVE" && <Button variant="outline" onClick={() => { if (confirm("Close this job now? Checkpoints not scanned are recorded as missed.")) patch({ action: "close" }, "Job closed"); }}>Close job</Button>}
          {["COMPLETED", "PARTIAL", "MISSED"].includes(j.status) && !j.invoiceId && <Button variant="outline" onClick={() => patch({ action: "reopen" }, "Job reopened")}>Reopen</Button>}
          {j.status === "SCHEDULED" && <Button variant="outline" className="text-destructive" onClick={async () => {
            if (!confirm("Remove this scheduled job?")) return;
            if (await act(() => api(`/api/patrol-jobs/${j.id}`, { method: "DELETE" }), "Job removed")) router.push("/patrols");
          }}>Remove</Button>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-5">
        <Stat label="Scanned" value={<span className="num" data-testid="job-scanned">{j.scanned}/{j.stopCount}</span>} />
        <Stat label="Missed" value={<span className="num">{j.missed}</span>} tone={j.missed ? "text-destructive" : undefined} />
        <Stat label="Flagged" value={<span className="num">{flagged}</span>} tone={flagged ? "text-warning" : undefined} />
        <Stat label="Avg between checkpoints" value={<span className="num">{gaps.length ? `${Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10} min` : "—"}</span>} />
        <Stat label="Billable" value={<span className="num">{["SCHEDULED", "ACTIVE"].includes(j.status) ? "—" : money(j.billable)}</span>} sub={`of ${money(j.rate)}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <Panel title="Timeline">
          <ol className="space-y-0 divide-y" data-testid="job-timeline">
            {j.stops.map((s, i) => {
              const scan = byStop.get(s.id);
              const dist = scan?.lat != null && scan.lng != null && s.latitude != null && s.longitude != null ? Math.round(haversineMetres(s.latitude, s.longitude, scan.lat, scan.lng)) : null;
              return (
                <li key={s.id} className="grid grid-cols-[1.5rem_1fr_auto] gap-2 py-2.5 text-[13px]" data-testid="timeline-row">
                  <span className="num pt-0.5 text-xs text-muted-foreground">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium"><MethodIcon method={s.method} /> {s.name}</div>
                    <div className="text-xs text-muted-foreground">{[s.siteName, s.zoneName].filter(Boolean).join(" · ") || s.address}</div>
                    {scan && (
                      <div className="mt-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          {scan.method && <Pill tone="grey">{METHOD_LABELS[scan.method as ScanMethod] ?? scan.method}</Pill>}
                          {scan.flags.map((f) => <Pill key={f} tone={flagTone(f)}>{FLAG_LABELS[f as ScanFlag] ?? f}</Pill>)}
                          {scan.lat != null && scan.lng != null && (
                            <a className="num flex items-center gap-0.5 text-muted-foreground hover:text-foreground" href={`https://www.openstreetmap.org/?mlat=${scan.lat}&mlon=${scan.lng}#map=18/${scan.lat}/${scan.lng}`} target="_blank" rel="noreferrer">
                              <MapPin className="h-3 w-3" /> {scan.lat.toFixed(5)}, {scan.lng.toFixed(5)}{scan.accuracyM ? ` ±${Math.round(scan.accuracyM)} m` : ""}{dist !== null ? ` · ${dist} m from checkpoint` : ""}
                            </a>
                          )}
                        </div>
                        {scan.note && <p className={scan.status === "MISSED" ? "text-xs text-destructive" : "text-xs"}>{scan.note}</p>}
                        {scan.photoId && (
                          <a href={`/api/patrol-jobs/${j.id}/photos/${scan.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={`/api/patrol-jobs/${j.id}/photos/${scan.id}`} alt={`Photo at ${s.name}`} className="h-16 w-16 rounded border object-cover" />
                            <Camera className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <StatusPill status={scan?.status === "SCANNED" ? "COMPLETED" : scan?.status ?? (j.status === "ACTIVE" ? "PENDING" : "SCHEDULED")} />
                    {scan && <div className="num mt-0.5 text-xs text-muted-foreground">{fmtTime(scan.at)}</div>}
                  </div>
                </li>
              );
            })}
          </ol>
        </Panel>
        <div className="space-y-4">
          <Panel title="Route taken">
            {ordered.some((s) => s.lat != null) ? <Track scans={ordered} /> : <p className="text-[13px] text-muted-foreground">No locations recorded yet.</p>}
          </Panel>
          <Panel title="Alerts">
            {j.alerts.length === 0 ? <p className="text-[13px] text-muted-foreground">None.</p> : (
              <ul className="space-y-1.5 text-[13px]" data-testid="job-alerts">
                {j.alerts.map((a) => <li key={a.id}><span className="font-medium">{ALERT_LABEL[a.key] ?? a.key}</span> <span className="text-muted-foreground">· {fmtDateTime(a.createdAt)} · {a.sentTo ?? "sending"}</span></li>)}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
