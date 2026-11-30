"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, CheckCircle2, QrCode, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";

interface QrResult { action: "clock-in" | "clock-out"; site: string; shift: { clockInAt: string | null; clockOutAt: string | null } }

interface Detector { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

function parseCode(raw: string): { s: string; c: string } | null {
  try {
    const u = new URL(raw, window.location.origin);
    const s = u.searchParams.get("s");
    const c = u.searchParams.get("c");
    if (u.pathname === "/m/qr" && s && c) return { s, c };
  } catch { /* not a URL */ }
  return null;
}

function Scanner({ onCode }: { onCode: (v: { s: string; c: string }) => void }) {
  const video = React.useRef<HTMLVideoElement>(null);
  const [state, setState] = React.useState<"idle" | "scanning" | "unsupported" | "denied">("idle");
  const [hint, setHint] = React.useState<string | null>(null);
  const stop = React.useRef<() => void>(() => {});

  React.useEffect(() => {
    if (!("BarcodeDetector" in window)) setState("unsupported");
    return () => stop.current();
  }, []);

  async function start() {
    const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
    if (!Ctor) return setState("unsupported");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    } catch {
      return setState("denied");
    }
    const detector = new Ctor({ formats: ["qr_code"] });
    const v = video.current;
    if (!v) return;
    v.srcObject = stream;
    await v.play().catch(() => {});
    setState("scanning");
    let alive = true;
    stop.current = () => { alive = false; stream.getTracks().forEach((t) => t.stop()); };
    const tick = async () => {
      if (!alive) return;
      try {
        const found = await detector.detect(v);
        for (const f of found) {
          const parsed = parseCode(f.rawValue);
          if (parsed) { stop.current(); onCode(parsed); return; }
          setHint("That isn't a Vigilo clock-in code. Point the camera at the code on the site's screen.");
        }
      } catch { /* frame not ready */ }
      setTimeout(tick, 250);
    };
    tick();
  }

  if (state === "unsupported") {
    return (
      <div className="rounded-lg border bg-card p-4 text-sm" data-testid="scan-unsupported">
        <p className="font-medium">Use your phone&apos;s camera app</p>
        <p className="mt-1 text-muted-foreground">
          This browser can&apos;t read QR codes itself. Open your phone&apos;s camera, point it at the code on the site&apos;s screen, and tap the link that appears. It opens here and clocks you in.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-lg border bg-black" hidden={state !== "scanning"}>
        <video ref={video} className="aspect-square w-full object-cover" playsInline muted />
      </div>
      {state !== "scanning" && (
        <Button className="h-12 w-full text-base" onClick={start}><Camera className="h-5 w-5" /> Open camera</Button>
      )}
      {state === "denied" && (
        <p className="text-sm text-muted-foreground">Camera access is off. Allow the camera for this app, or scan with your phone&apos;s camera app instead.</p>
      )}
      {hint && <p className="text-sm text-warning">{hint}</p>}
    </div>
  );
}

function QrClock() {
  const params = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const s = params.get("s");
  const c = params.get("c");
  const [result, setResult] = React.useState<{ ok: true; r: QrResult } | { ok: false; message: string } | null>(null);
  const sent = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!s || !c) return;
    const key = `${s}.${c}`;
    if (sent.current === key) return;
    sent.current = key;
    setResult(null);
    if (!navigator.onLine) {
      setResult({ ok: false, message: "You're offline. QR clock-in needs a connection. Use the Clock in button on the Today screen instead: it saves your time on this phone." });
      return;
    }
    api<QrResult>(`/api/m/qr`, { method: "POST", body: JSON.stringify({ siteId: s, code: c }) })
      .then((r) => {
        setResult({ ok: true, r });
        qc.invalidateQueries({ queryKey: ["m-me"] });
        qc.invalidateQueries({ queryKey: ["m-shifts"] });
      })
      .catch((e) => setResult({ ok: false, message: e instanceof Error ? e.message : "That didn't work. Try again." }));
  }, [s, c, qc]);

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Scan QR</h1>
      {s && c ? (
        result === null ? (
          <p className="text-muted-foreground">Checking the code…</p>
        ) : result.ok ? (
          <section className="rounded-lg border border-success/50 bg-success/[0.07] p-4" data-testid="qr-success">
            <div className="flex items-center gap-2 font-semibold text-success"><CheckCircle2 className="h-5 w-5" /> {result.r.action === "clock-in" ? "Clocked in" : "Clocked out"}</div>
            <p className="mt-1 text-sm">
              {result.r.site} at {fmtInTz((result.r.action === "clock-in" ? result.r.shift.clockInAt : result.r.shift.clockOutAt) ?? new Date(), "HH:mm")}
            </p>
            <Button asChild className="mt-4 h-11 w-full"><Link href="/m">Done</Link></Button>
          </section>
        ) : (
          <section className="notice-danger rounded-lg border p-4" data-testid="qr-error">
            <div className="flex items-center gap-2 font-semibold"><XCircle className="h-5 w-5" /> Not clocked</div>
            <p className="mt-1 text-sm">{result.message}</p>
            <Button variant="outline" className="mt-4 h-11 w-full" onClick={() => { sent.current = null; router.replace("/m/qr"); }}>Scan again</Button>
          </section>
        )
      ) : (
        <>
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <QrCode className="mt-0.5 h-4 w-4 shrink-0" />
            Scan the code on the site&apos;s screen to clock in. Scan it again at the end of your shift to clock out. No location needed.
          </p>
          <Scanner onCode={(v) => router.replace(`/m/qr?s=${encodeURIComponent(v.s)}&c=${encodeURIComponent(v.c)}`)} />
        </>
      )}
    </div>
  );
}

export default function QrPage() {
  return (
    <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
      <QrClock />
    </React.Suspense>
  );
}
