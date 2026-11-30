"use client";
import * as React from "react";
import { useParams } from "next/navigation";
import QRCode from "qrcode";
import { VigiloMark, VigiloWordmark } from "@/components/shell/logo";
import { fmtInTz } from "@/lib/date";

interface KioskData { siteName: string; path: string; code: string; expiresAt: string; serverTime: string }

const REFRESH_MS = 30_000;

/**
 * Site tablet: shows the site's rotating clock-in QR code. No sign-in; the
 * token in the link is what lets it show the code. Staff scan it with the
 * Vigilo staff app (or their camera app) to clock in or out.
 */
export default function KioskPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = React.useState<KioskData | null>(null);
  const [svg, setSvg] = React.useState<string>("");
  const [error, setError] = React.useState<string | null>(null);
  const [now, setNow] = React.useState<Date | null>(null);
  const skew = React.useRef(0);

  React.useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const res = await fetch(`/api/kiosk/${encodeURIComponent(token)}`, { cache: "no-store" });
        const body = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) { setError(body.error || "This kiosk isn't available."); setData(null); return; }
        skew.current = new Date(body.serverTime).getTime() - Date.now();
        const link = `${window.location.origin}${body.path}`;
        const out = await QRCode.toString(link, { type: "svg", errorCorrectionLevel: "M", margin: 1, color: { dark: "#0B1220", light: "#FFFFFF" } });
        if (!alive) return;
        setSvg(out);
        setData(body);
        setError(null);
      } catch {
        if (alive) setError("No connection. The code will come back when the tablet is online.");
      }
    }
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => { alive = false; clearInterval(t); };
  }, [token]);

  React.useEffect(() => {
    setNow(new Date(Date.now() + skew.current));
    const t = setInterval(() => setNow(new Date(Date.now() + skew.current)), 1000);
    return () => clearInterval(t);
  }, []);

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center gap-6 bg-background p-6 text-center">
      <div className="flex items-center gap-2">
        <VigiloMark className="h-6 w-6" />
        <VigiloWordmark className="text-lg" />
      </div>
      {data && <h1 className="font-display text-3xl font-bold" data-testid="kiosk-site">{data.siteName}</h1>}
      <div className="num text-5xl font-medium" aria-live="off" data-testid="kiosk-time">{now ? fmtInTz(now, "HH:mm:ss") : ""}</div>
      {now && <div className="text-muted-foreground">{fmtInTz(now, "EEEE d MMMM")}</div>}
      {error ? (
        <p className="notice-danger max-w-sm rounded-lg border p-4 text-sm" data-testid="kiosk-error">{error}</p>
      ) : data && svg ? (
        <>
          <div
            className="w-[min(80vw,420px)] rounded-xl border bg-white p-4 shadow-sm [&>svg]:h-auto [&>svg]:w-full"
            data-testid="kiosk-qr"
            data-link={data.path}
            aria-label="Clock-in QR code"
            role="img"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
          <p className="max-w-sm text-sm text-muted-foreground">
            Scan with the Vigilo staff app or your phone&apos;s camera to clock in or out. The code changes every minute.
          </p>
        </>
      ) : (
        <p className="text-muted-foreground">Loading…</p>
      )}
    </main>
  );
}
