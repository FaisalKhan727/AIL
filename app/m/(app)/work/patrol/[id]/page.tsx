"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { ArrowLeft, Camera, Check, KeyRound, MapPin, Nfc, QrCode, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtTime } from "@/lib/date";
import { cn } from "@/lib/utils";
import { fileToDataUrl } from "@/lib/file-to-dataurl";
import { FLAG_LABELS, type ScanFlag } from "@/lib/patrol/rules";
import type { ScanBody } from "@/lib/patrol/scan-schema";
import { StatusPill, useAct } from "@/components/ops/kit";
import { MethodIcon } from "@/components/patrols/setup";
import { NfcHelp, QrCamera, useNfc } from "@/components/guard-app/patrol-scanners";
import { sendScan, type ScanCheckpointRef } from "@/components/guard-app/patrol-scan-api";
import { QueuedScansNote } from "@/components/guard-app/patrol-sync";

interface Stop {
  id: string; name: string; address: string | null; instructions: string | null; method: string;
  siteId: string | null; siteName: string | null; zoneId: string | null; zoneName: string | null;
  requirePhoto: boolean; requireNote: boolean; status: string; at: string | null; note: string | null; scanMethod: string | null; flags: string[];
}
interface Zone { id: string; siteId: string; name: string; description: string | null; instructions: string | null; accessNotes: string | null; hasAccessNotes: boolean }
interface Job {
  id: string; code: string; name: string; status: string; tour: number; startedAt: string | null; windowStart: string | null; windowEnd: string | null; enforceOrder: boolean;
  vehicle: { code: string; rego: string } | null; checkItems: string[]; stops: Stop[]; zones: Zone[]; sites: { id: string; name: string; address: string }[];
}
/** A tag or label scan the server wants a photo or note for. */
interface NeedsInput { body: ScanBody; checkpoint: ScanCheckpointRef; message: string }

export default function GuardPatrol() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const act = useAct();
  const { toast } = useToast();
  const { data: job, isLoading } = useQuery<Job>({ queryKey: ["m-patrol", id], queryFn: () => api(`/api/m/patrol/${id}`) });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<"" | "manual" | "miss">("");
  const [reason, setReason] = React.useState("");
  const [note, setNote] = React.useState("");
  const [photo, setPhoto] = React.useState<string | null>(null);
  const [camera, setCamera] = React.useState(false);
  const [needs, setNeeds] = React.useState<NeedsInput | null>(null);
  const [failed, setFailed] = React.useState<Set<string>>(new Set());
  const [odo, setOdo] = React.useState("");
  const [fuel, setFuel] = React.useState("Full");
  const [checkNotes, setCheckNotes] = React.useState("");

  const resetInputs = () => { setMode(""); setReason(""); setNote(""); setPhoto(null); };
  const post = async (body: Record<string, unknown>, ok?: string) => {
    const done = await act(async () => {
      const fresh = await api<Job>(`/api/m/patrol/${id}`, { method: "POST", body: JSON.stringify(body) });
      qc.setQueryData(["m-patrol", id], fresh);
      qc.invalidateQueries({ queryKey: ["m-work"] });
    }, ok);
    setBusy(null);
    return done;
  };

  const scan = React.useCallback(async (body: ScanBody, label: string) => {
    setBusy(body.checkpointId ?? "scan");
    const r = await sendScan(`/api/m/patrol/${id}`, { ...body, action: "scan" }, label, id);
    setBusy(null);
    if (r.kind === "queued") {
      toast({ title: "Saved on this phone", description: `${label} will be sent when you're back online.`, variant: "success" });
      resetInputs(); setOpen(null);
      return;
    }
    if (r.kind === "error") {
      if ((r.code === "needs_photo" || r.code === "needs_note") && r.checkpoint) { setNeeds({ body, checkpoint: r.checkpoint, message: r.message }); return; }
      toast({ title: "Not recorded", description: r.message, variant: "error" });
      return;
    }
    const { scan: s, ...fresh } = r.data as unknown as Job & { scan?: { duplicate: boolean; flags: string[]; checkpoint: ScanCheckpointRef } };
    qc.setQueryData(["m-patrol", id], fresh);
    qc.invalidateQueries({ queryKey: ["m-work"] });
    const flags = (s?.flags ?? []).filter((f) => f !== "OFFLINE").map((f) => FLAG_LABELS[f as ScanFlag] ?? f);
    toast({ title: s?.duplicate ? `${s.checkpoint.name} was already scanned` : `Scanned ${s?.checkpoint.name ?? label}`, description: flags.length ? `Flagged: ${flags.join(", ")}` : undefined, variant: "success" });
    resetInputs(); setNeeds(null); setOpen(null);
  }, [id, qc, toast]);

  const nfc = useNfc((uid) => { if (!busy) scan({ method: "NFC", nfcUid: uid, note: note || null, photo }, "NFC tag"); });
  const stopNfc = nfc.stop;
  React.useEffect(() => { if (job && job.status !== "ACTIVE") stopNfc(); }, [job?.status, job, stopNfc]);

  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (!job) return <p className="text-muted-foreground">Patrol not found.</p>;
  const done = job.stops.filter((s) => s.status !== "PENDING").length;
  const pending = job.stops.filter((s) => s.status === "PENDING");
  const next = pending[0];

  // Group the checkpoints by site, then sub-site, in route order.
  const groups: { key: string; siteName: string | null; zone: Zone | null; zoneName: string | null; stops: (Stop & { n: number })[] }[] = [];
  job.stops.forEach((s, i) => {
    const key = `${s.siteId ?? "-"}:${s.zoneId ?? "-"}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.stops.push({ ...s, n: i + 1 });
    else groups.push({ key, siteName: s.siteName, zone: job.zones.find((z) => z.id === s.zoneId) ?? null, zoneName: s.zoneName, stops: [{ ...s, n: i + 1 }] });
  });

  const photoInput = (required: boolean) => (
    <div className="space-y-1">
      <Label htmlFor="cp-photo">{required ? "Photo (required)" : "Photo (optional)"}</Label>
      <Input id="cp-photo" type="file" accept="image/*" capture="environment" onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return setPhoto(null);
        try { setPhoto((await fileToDataUrl(f)).dataUrl); } catch (err) { toast({ title: "That photo couldn't be used", description: err instanceof Error ? err.message : "", variant: "error" }); }
      }} />
      {photo && <p className="flex items-center gap-1 text-xs text-success"><Camera className="h-3 w-3" /> Photo added</p>}
    </div>
  );

  return (
    <div className="space-y-4">
      <Link href="/m/work" className="flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Tasks</Link>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-xl font-bold"><span className="font-mono">{job.code}</span> {job.name}</h1>
          <p className="text-sm text-muted-foreground">
            {job.vehicle ? `${job.vehicle.code} · ${job.vehicle.rego}` : "On foot"}{job.tour > 1 ? ` · tour ${job.tour}` : ""}
            {job.windowStart ? ` · ${fmtTime(job.windowStart)}–${job.windowEnd ? fmtTime(job.windowEnd) : ""}` : ""}{job.startedAt ? ` · started ${fmtTime(job.startedAt)}` : ""}
          </p>
        </div>
        <StatusPill status={job.status} />
      </div>
      <QueuedScansNote jobId={job.id} />

      {job.status === "SCHEDULED" && (
        <section className="space-y-3 rounded-lg border bg-card p-4">
          {job.vehicle ? (
            <>
              <div className="eyebrow">Vehicle check — untick anything that fails</div>
              <ul className="space-y-1.5">
                {job.checkItems.map((item) => (
                  <li key={item}>
                    <label className="flex items-center gap-2.5 text-sm">
                      <input type="checkbox" className="h-4 w-4" checked={!failed.has(item)} onChange={(e) => setFailed((f) => { const n = new Set(f); if (e.target.checked) n.delete(item); else n.add(item); return n; })} />
                      <span className={failed.has(item) ? "text-red-700" : ""}>{item}{failed.has(item) ? " — FAIL" : ""}</span>
                    </label>
                  </li>
                ))}
              </ul>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label htmlFor="odo">Odometer (km)</Label><Input id="odo" inputMode="numeric" value={odo} onChange={(e) => setOdo(e.target.value.replace(/\D/g, ""))} /></div>
                <div className="space-y-1"><Label htmlFor="fuel">Fuel</Label><Select id="fuel" value={fuel} onChange={(e) => setFuel(e.target.value)}>{["Full", "3/4", "1/2", "1/4", "Low"].map((f) => <option key={f}>{f}</option>)}</Select></div>
              </div>
              <Input placeholder={failed.size ? "Describe the fault" : "Notes (optional)"} value={checkNotes} onChange={(e) => setCheckNotes(e.target.value)} />
            </>
          ) : <p className="text-sm text-muted-foreground">{job.stops.length} checkpoints across {job.sites.length || 1} site{job.sites.length === 1 ? "" : "s"}.</p>}
          <Button
            className="h-12 w-full text-base"
            disabled={busy === "start" || (failed.size > 0 && !checkNotes.trim())}
            onClick={() => { setBusy("start"); post({ action: "start", ...(job.vehicle ? { check: { odometer: odo || undefined, fuel, failed: Array.from(failed), notes: checkNotes || undefined } } : {}) }, "Patrol started"); }}
          >
            {busy === "start" ? "Starting…" : "Start patrol"}
          </Button>
        </section>
      )}

      {job.status !== "SCHEDULED" && (
        <>
          <div>
            <div className="mb-1.5 flex justify-between text-xs text-muted-foreground"><span>Progress{job.enforceOrder ? " · in route order" : ""}</span><span className="num" data-testid="patrol-progress">{done}/{job.stops.length}</span></div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-success" style={{ width: `${(done / Math.max(1, job.stops.length)) * 100}%` }} /></div>
          </div>

          {job.status === "ACTIVE" && (
            <section className="space-y-2 rounded-lg border bg-card p-3">
              <div className="grid grid-cols-2 gap-2">
                <Button variant={nfc.state === "listening" ? "default" : "outline"} className="h-11" disabled={nfc.state === "unsupported"} onClick={() => (nfc.state === "listening" ? nfc.stop() : nfc.start())} data-testid="nfc-button">
                  <Nfc className="h-4 w-4" /> {nfc.state === "listening" ? "Tap a tag…" : "Read NFC tag"}
                </Button>
                <Button variant="outline" className="h-11" onClick={() => setCamera((c) => !c)}><QrCode className="h-4 w-4" /> Scan QR label</Button>
              </div>
              <NfcHelp state={nfc.state} />
              {camera && <QrCamera onClose={() => setCamera(false)} onToken={(t) => { setCamera(false); scan({ method: "QR", qrToken: t }, "QR label"); }} />}
            </section>
          )}

          {needs && (
            <section className="space-y-2 rounded-lg border border-primary bg-card p-3" data-testid="needs-input">
              <div className="text-sm font-medium">{needs.checkpoint.name}</div>
              <p className="text-xs text-muted-foreground">{needs.message}</p>
              {needs.checkpoint.requirePhoto && photoInput(true)}
              {needs.checkpoint.requireNote && <Input placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} />}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" onClick={() => { setNeeds(null); resetInputs(); }}>Cancel</Button>
                <Button disabled={(needs.checkpoint.requirePhoto && !photo) || (needs.checkpoint.requireNote && !note.trim())} onClick={() => scan({ ...needs.body, photo, note: note || null }, needs.checkpoint.name)}>Record scan</Button>
              </div>
            </section>
          )}

          <div className="space-y-4">
            {groups.map((g) => (
              <section key={g.key} className="space-y-2">
                <header className="px-0.5">
                  <div className="text-[13px] font-semibold">{g.siteName ?? "Checkpoints"}{g.zoneName ? <span className="font-normal text-muted-foreground"> · {g.zoneName}</span> : null}</div>
                  {g.zone?.instructions && <p className="text-xs text-muted-foreground">{g.zone.instructions}</p>}
                  {job.status === "ACTIVE" && g.zone?.accessNotes && (
                    <p className="mt-1 flex items-start gap-1.5 rounded-md bg-muted/60 px-2 py-1.5 text-xs" data-testid="access-notes"><KeyRound className="mt-0.5 h-3 w-3 shrink-0" /> {g.zone.accessNotes}</p>
                  )}
                </header>
                <ol className="space-y-2">
                  {g.stops.map((s) => {
                    const isNext = job.status === "ACTIVE" && s.id === next?.id;
                    const expanded = job.status === "ACTIVE" && s.status !== "SCANNED" && open === s.id;
                    return (
                      <li key={s.id} className={cn("rounded-lg border bg-card p-3", isNext && "border-primary", s.status === "MISSED" && "border-destructive/50")} data-testid="patrol-checkpoint">
                        <button type="button" className="flex w-full items-start gap-3 text-left" disabled={job.status !== "ACTIVE" || s.status === "SCANNED"} onClick={() => { setOpen(open === s.id ? null : s.id); resetInputs(); }}>
                          <span className={cn("num grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs", s.status === "SCANNED" ? "bg-success/20 text-success" : s.status === "MISSED" ? "bg-destructive/20 text-red-700" : "bg-muted text-muted-foreground")}>
                            {s.status === "SCANNED" ? <Check className="h-3.5 w-3.5" /> : s.n}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5 font-medium leading-snug"><MethodIcon method={s.method} /> {s.name}</span>
                            {s.instructions && s.status === "PENDING" && <span className="mt-1 block text-xs text-muted-foreground">{s.instructions}</span>}
                            {s.at && <span className="num mt-1 block text-xs text-muted-foreground">{s.status === "SCANNED" ? "Scanned" : "Missed"} {fmtTime(s.at)}{s.note ? ` · ${s.note}` : ""}</span>}
                            {s.flags.filter((f) => f !== "OFFLINE").length > 0 && <span className="mt-0.5 flex items-center gap-1 text-xs text-warning"><TriangleAlert className="h-3 w-3" /> {s.flags.filter((f) => f !== "OFFLINE").map((f) => FLAG_LABELS[f as ScanFlag] ?? f).join(", ")}</span>}
                          </span>
                        </button>
                        {expanded && (
                          <div className="mt-3 space-y-2 border-t pt-3">
                            {mode === "" && (
                              <>
                                {(s.requirePhoto || s.requireNote) && (
                                  <div className="space-y-2">
                                    {s.requirePhoto && photoInput(true)}
                                    {s.requireNote && <Input placeholder="Note (required)" value={note} onChange={(e) => setNote(e.target.value)} />}
                                  </div>
                                )}
                                {s.method === "GPS" && <Button className="h-11 w-full" disabled={busy === s.id} onClick={() => scan({ method: "GPS", checkpointId: s.id, note: note || null, photo }, s.name)}><MapPin className="h-4 w-4" /> {busy === s.id ? "Checking location…" : "Check in here"}</Button>}
                                {s.method === "MANUAL" && <Button className="h-11 w-full" disabled={busy === s.id} onClick={() => scan({ method: "MANUAL", checkpointId: s.id, note: note || null, photo }, s.name)}>{busy === s.id ? "Recording…" : "Attended — check in"}</Button>}
                                {(s.method === "NFC" || s.method === "QR") && <p className="text-xs text-muted-foreground">{s.method === "NFC" ? "Tap the NFC tag (Read NFC tag above) or scan the QR label." : "Scan the QR label with Scan QR label above, or with your phone's camera."}</p>}
                                <div className="grid grid-cols-2 gap-2">
                                  {s.method !== "MANUAL" ? <Button variant="outline" onClick={() => setMode("manual")}>Can&apos;t scan</Button> : <span />}
                                  <Button variant="outline" onClick={() => setMode("miss")}>Can&apos;t attend</Button>
                                </div>
                              </>
                            )}
                            {mode !== "" && (
                              <div className="space-y-2">
                                <Input autoFocus placeholder={mode === "manual" ? "Why can't it be scanned? (tag missing, label damaged…)" : "Why? (locked gate, road closed…)"} value={reason} onChange={(e) => setReason(e.target.value)} />
                                {mode === "manual" && s.requirePhoto && photoInput(true)}
                                <p className="text-xs text-muted-foreground">{mode === "manual" ? "Manual check-ins are flagged for the office." : "The checkpoint is recorded as missed."}</p>
                                <div className="grid grid-cols-2 gap-2">
                                  <Button variant="outline" onClick={() => setMode("")}>Back</Button>
                                  {mode === "manual"
                                    ? <Button disabled={reason.trim().length < 3 || busy === s.id || (s.requirePhoto && !photo)} onClick={() => scan({ method: "MANUAL", checkpointId: s.id, note: reason, photo }, s.name)}>Check in manually</Button>
                                    : <Button variant="destructive" disabled={reason.trim().length < 3} onClick={async () => { if (await post({ action: "miss", stopId: s.id, note: reason })) { resetInputs(); setOpen(null); } }}>Mark missed</Button>}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
          {job.status === "ACTIVE" && (
            <Button className="h-12 w-full text-base" variant={next ? "outline" : "default"} disabled={busy === "complete"} onClick={() => {
              if (pending.length && !confirm(`${pending.length} checkpoint${pending.length === 1 ? " hasn't" : "s haven't"} been scanned. Finish anyway? ${pending.length === 1 ? "It" : "They"} will be recorded as missed.`)) return;
              setBusy("complete"); post({ action: "complete" }, "Patrol completed");
            }}>
              {next ? `Finish patrol (${pending.length} still open)` : "Finish patrol"}
            </Button>
          )}
          {job.status !== "ACTIVE" && <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">This patrol is closed. Thanks.</p>}
        </>
      )}
    </div>
  );
}
