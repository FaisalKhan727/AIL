"use client";
import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, CheckCircle2, CloudOff, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fileToDataUrl } from "@/lib/file-to-dataurl";
import { isCheckpointToken } from "@/lib/patrol/tokens";
import { newOpId } from "@/lib/patrol/scan-queue";
import { FLAG_LABELS, type ScanFlag } from "@/lib/patrol/rules";
import { sendScan, type ScanCheckpointRef, type SendResult } from "@/components/guard-app/patrol-scan-api";

export default function ScanPage() {
  return <Suspense fallback={null}><Scan /></Suspense>;
}

// Where a checkpoint's QR label (/c/<token>) lands: records the scan on the
// guard's patrol under way, asking for a photo or note when the checkpoint
// needs one. Offline, the scan is kept on the phone and sent later.
function Scan() {
  const token = useSearchParams().get("t") ?? "";
  const qc = useQueryClient();
  const [result, setResult] = React.useState<SendResult | null>(null);
  const [note, setNote] = React.useState("");
  const [photo, setPhoto] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // One op id per page load: reloading or resubmitting the same scan is applied once.
  const opId = React.useRef(newOpId());
  const started = React.useRef(false);

  const send = React.useCallback(async (extra: { note?: string | null; photo?: string | null } = {}) => {
    setBusy(true);
    const r = await sendScan("/api/m/patrol/scan", { method: "QR", qrToken: token, opId: opId.current, ...extra }, "QR label");
    setResult(r);
    setBusy(false);
    if (r.kind === "ok") { qc.invalidateQueries({ queryKey: ["m-patrol"] }); qc.invalidateQueries({ queryKey: ["m-work"] }); }
  }, [token, qc]);

  React.useEffect(() => {
    if (started.current || !isCheckpointToken(token)) return;
    started.current = true;
    send();
  }, [token, send]);

  if (!isCheckpointToken(token)) return <Outcome tone="bad" title="That isn't a checkpoint label" body="Scan the QR label on the checkpoint, or open your patrol from Tasks." />;
  if (!result || (busy && result.kind !== "error")) return <p className="py-10 text-center text-muted-foreground">Recording the scan…</p>;

  if (result.kind === "queued") return <Outcome tone="queued" title="Saved on this phone" body="There's no connection. The scan will be sent when you're back online, with the time you scanned it." />;
  if (result.kind === "ok") {
    const d = result.data as { duplicate?: boolean; checkpoint?: ScanCheckpointRef; flags?: string[]; jobId?: string };
    const flags = (d.flags ?? []).filter((f) => f !== "OFFLINE").map((f) => FLAG_LABELS[f as ScanFlag] ?? f);
    return (
      <Outcome tone="ok" title={d.duplicate ? `${d.checkpoint?.name} was already scanned` : `Scanned ${d.checkpoint?.name}`} body={flags.length ? `Flagged for the office: ${flags.join(", ")}.` : "Carry on to the next checkpoint."}>
        {d.jobId && <Button asChild className="h-11 w-full"><Link href={`/m/work/patrol/${d.jobId}`}>Back to the patrol</Link></Button>}
      </Outcome>
    );
  }
  const cp = result.checkpoint;
  if ((result.code === "needs_photo" || result.code === "needs_note") && cp) {
    return (
      <section className="space-y-3 rounded-lg border bg-card p-4" data-testid="needs-input">
        <h1 className="font-display text-lg font-bold">{cp.name}</h1>
        <p className="text-sm text-muted-foreground">{result.message}</p>
        {cp.requirePhoto && (
          <div className="space-y-1">
            <Label htmlFor="photo">Photo</Label>
            <Input id="photo" type="file" accept="image/*" capture="environment" onChange={async (e) => { const f = e.target.files?.[0]; setPhoto(f ? (await fileToDataUrl(f)).dataUrl : null); }} />
            {photo && <p className="flex items-center gap-1 text-xs text-success"><Camera className="h-3 w-3" /> Photo added</p>}
          </div>
        )}
        {cp.requireNote && <div className="space-y-1"><Label htmlFor="note">Note</Label><Input id="note" value={note} onChange={(e) => setNote(e.target.value)} /></div>}
        <Button className="h-11 w-full" disabled={busy || (cp.requirePhoto && !photo) || (cp.requireNote && !note.trim())} onClick={() => send({ note: note || null, photo })}>{busy ? "Recording…" : "Record scan"}</Button>
      </section>
    );
  }
  return (
    <Outcome tone="bad" title={cp ? `${cp.name} wasn't recorded` : "Scan not recorded"} body={result.message}>
      {result.code === "job_not_active" && result.jobId && <Button asChild className="h-11 w-full"><Link href={`/m/work/patrol/${result.jobId}`}>Open the patrol</Link></Button>}
      <Button asChild variant="outline" className="h-11 w-full"><Link href="/m/work">Tasks</Link></Button>
    </Outcome>
  );
}

function Outcome({ tone, title, body, children }: { tone: "ok" | "bad" | "queued"; title: string; body: string; children?: React.ReactNode }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "queued" ? CloudOff : XCircle;
  return (
    <div className="space-y-4 py-6 text-center" data-testid={`scan-${tone}`}>
      <Icon className={tone === "ok" ? "mx-auto h-12 w-12 text-success" : tone === "queued" ? "mx-auto h-12 w-12 text-warning" : "mx-auto h-12 w-12 text-destructive"} />
      <div>
        <h1 className="font-display text-lg font-bold">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{body}</p>
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}
