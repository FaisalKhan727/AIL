"use client";
// Reading checkpoints on the phone: NFC tags through Web NFC (Chrome on
// Android only; iPhone browsers have no NFC access, so iPhone users scan the
// QR label and the native app reads tags), QR labels through the camera
// (BarcodeDetector where the browser has it, else the phone's camera app
// opening the label's /c/<token> link), and the phone's location.
import * as React from "react";
import { Camera, Nfc, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tokenFromScan } from "@/lib/patrol/tokens";

export interface Fix { lat: number; lng: number; accuracy: number }

export function getFix(timeoutMs = 8000): Promise<Fix | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    const t = setTimeout(() => resolve(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(t); resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }); },
      () => { clearTimeout(t); resolve(null); },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15_000 },
    );
  });
}

interface NdefReading { serialNumber: string }
interface NdefReaderLike extends EventTarget {
  scan(opts?: { signal?: AbortSignal }): Promise<void>;
  onreading: ((e: NdefReading) => void) | null;
  onreadingerror: (() => void) | null;
}
type NdefCtor = new () => NdefReaderLike;

export function nfcSupported(): boolean {
  return typeof window !== "undefined" && "NDEFReader" in window;
}

export function isIos(): boolean {
  return typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent);
}

/**
 * Listen for NFC tags until stopped. Calls onUid with each tag's serial
 * number (e.g. "04:a2:3b:4c:5d:6e:80"). Must be started from a tap.
 */
export function useNfc(onUid: (uid: string) => void) {
  const [state, setState] = React.useState<"idle" | "listening" | "unsupported" | "denied" | "error">("idle");
  const abort = React.useRef<AbortController | null>(null);
  const cb = React.useRef(onUid);
  React.useEffect(() => { cb.current = onUid; });
  React.useEffect(() => {
    if (!nfcSupported()) setState("unsupported");
    return () => abort.current?.abort();
  }, []);

  const start = React.useCallback(async () => {
    const Ctor = (window as unknown as { NDEFReader?: NdefCtor }).NDEFReader;
    if (!Ctor) return setState("unsupported");
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const reader = new Ctor();
      reader.onreading = (e) => { if (e.serialNumber) cb.current(e.serialNumber); };
      reader.onreadingerror = () => setState("error");
      await reader.scan({ signal: ctl.signal });
      setState("listening");
    } catch (e) {
      setState((e as { name?: string })?.name === "NotAllowedError" ? "denied" : "error");
    }
  }, []);
  const stop = React.useCallback(() => { abort.current?.abort(); abort.current = null; setState((s) => (s === "unsupported" ? s : "idle")); }, []);
  return { state, start, stop };
}

interface Detector { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

export function qrCameraSupported(): boolean {
  return typeof window !== "undefined" && "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);
}

/** Camera viewfinder that reads checkpoint QR labels; calls onToken once and closes. */
export function QrCamera({ onToken, onClose }: { onToken: (token: string) => void; onClose: () => void }) {
  const video = React.useRef<HTMLVideoElement>(null);
  const [state, setState] = React.useState<"starting" | "scanning" | "denied" | "unsupported">("starting");
  const [hint, setHint] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    let stream: MediaStream | null = null;
    (async () => {
      const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
      if (!Ctor || !navigator.mediaDevices?.getUserMedia) return setState("unsupported");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch {
        return setState("denied");
      }
      const v = video.current;
      if (!alive || !v) return stream.getTracks().forEach((t) => t.stop());
      v.srcObject = stream;
      await v.play().catch(() => {});
      setState("scanning");
      const detector = new Ctor({ formats: ["qr_code"] });
      const tick = async () => {
        if (!alive) return;
        try {
          for (const f of await detector.detect(v)) {
            const t = tokenFromScan(f.rawValue);
            if (t) { alive = false; stream?.getTracks().forEach((x) => x.stop()); onToken(t); return; }
            setHint("That isn't a checkpoint label.");
          }
        } catch { /* frame not ready */ }
        setTimeout(tick, 250);
      };
      tick();
    })();
    return () => { alive = false; stream?.getTracks().forEach((t) => t.stop()); };
  }, [onToken]);

  return (
    <div className="space-y-2 rounded-lg border bg-card p-3" data-testid="qr-camera">
      <div className="flex items-center justify-between text-sm font-medium">
        <span className="flex items-center gap-1.5"><Camera className="h-4 w-4" /> Scan the checkpoint&apos;s QR label</span>
        <Button size="sm" variant="ghost" className="h-7 px-1.5" aria-label="Close camera" onClick={onClose}><X className="h-4 w-4" /></Button>
      </div>
      {state === "unsupported" || state === "denied" ? (
        <p className="text-[13px] text-muted-foreground">
          {state === "denied" ? "The camera isn't allowed for this app. " : "This browser can't read QR codes itself. "}
          Open your phone&apos;s camera app and point it at the label, then tap the link that appears. It opens here and records the scan.
        </p>
      ) : (
        <>
          <video ref={video} className="aspect-square w-full rounded-md bg-black object-cover" muted playsInline />
          <p className="text-xs text-muted-foreground">{hint ?? (state === "starting" ? "Starting the camera…" : "Hold the label inside the frame.")}</p>
        </>
      )}
    </div>
  );
}

/** What a guard reads about NFC on this phone. */
export function NfcHelp({ state }: { state: string }) {
  if (state === "unsupported") {
    return (
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="nfc-unsupported">
        <Nfc className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {isIos() ? "iPhones can't read NFC tags in a browser. Scan the QR label on the checkpoint instead (the Vigilo app for iPhone reads tags)." : "This browser can't read NFC tags. Use Chrome on Android, or scan the QR label."}
      </p>
    );
  }
  if (state === "denied") return <p className="text-xs text-destructive">NFC isn&apos;t allowed for this site. Allow it in Chrome&apos;s site settings, or scan the QR label.</p>;
  if (state === "error") return <p className="text-xs text-destructive">The tag couldn&apos;t be read. Turn NFC on in the phone&apos;s settings and try again.</p>;
  return null;
}
