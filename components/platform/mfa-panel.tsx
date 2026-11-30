"use client";
// Two-step sign-in for the signed-in user: set up with an authenticator app
// (QR code), confirm with a code, keep the recovery codes, turn off with
// password and code. Used in console Settings, /mfa-setup and the client portal.
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

interface Status { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number; requiredByCompany: boolean; email: string }
interface Setup { secret: string; otpauth: string; qr: string }

async function call<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const res = await fetch(endpoint, { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : `Request failed (${res.status})`);
  return body as T;
}

export function MfaPanel({ endpoint, onEnabled }: { endpoint: string; onEnabled?: () => void }) {
  const [status, setStatus] = React.useState<Status | null>(null);
  const [setup, setSetup] = React.useState<Setup | null>(null);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [code, setCode] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [mode, setMode] = React.useState<"idle" | "disable" | "regen">("idle");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(() => call<Status>(endpoint).then(setStatus).catch((e) => setError(e.message)), [endpoint]);
  React.useEffect(() => { void load(); }, [load]);

  async function run<T>(fn: () => Promise<T>) {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(e instanceof Error ? e.message : "That didn't work"); return undefined; } finally { setBusy(false); }
  }

  const start = () => run(async () => { setSetup(await call<Setup>(endpoint, { method: "POST", body: JSON.stringify({ action: "start" }) })); setCode(""); });
  const confirm = () => run(async () => {
    const r = await call<{ recoveryCodes: string[] }>(endpoint, { method: "POST", body: JSON.stringify({ action: "confirm", code }) });
    setCodes(r.recoveryCodes); setSetup(null); setCode(""); await load();
  });
  const disable = () => run(async () => {
    await call(endpoint, { method: "POST", body: JSON.stringify({ action: "disable", code, password }) });
    setMode("idle"); setCode(""); setPassword(""); setCodes(null); await load();
  });
  const regen = () => run(async () => {
    const r = await call<{ recoveryCodes: string[] }>(endpoint, { method: "POST", body: JSON.stringify({ action: "recovery_codes", code }) });
    setCodes(r.recoveryCodes); setMode("idle"); setCode(""); await load();
  });

  if (!status) return <p className="text-[13px] text-muted-foreground">{error ?? "Loading…"}</p>;

  return (
    <div className="space-y-4 text-[14px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Two-step sign-in</span>
        {status.enabled
          ? <Badge className="border-success/25 bg-success/[0.08] text-success">On</Badge>
          : <Badge className="border-border bg-muted text-muted-foreground">Off</Badge>}
        {status.requiredByCompany && <span className="text-[13px] text-muted-foreground">Required by your company</span>}
      </div>

      {codes && (
        <div className="rounded-md border bg-muted/40 p-3" data-testid="recovery-codes">
          <p className="text-[13px] font-medium">Recovery codes</p>
          <p className="mt-1 text-[13px] text-muted-foreground">Each works once if you lose your phone. Store them somewhere safe: they won&apos;t be shown again.</p>
          <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-[13px] sm:grid-cols-5">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(codes.join("\n"))}>Copy</Button>
            <Button size="sm" onClick={() => { setCodes(null); onEnabled?.(); }}>I&apos;ve saved them</Button>
          </div>
        </div>
      )}

      {!status.enabled && !setup && (
        <div className="space-y-2">
          <p className="text-[13px] text-muted-foreground">After your password, you&apos;ll enter a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and similar).</p>
          <Button onClick={start} disabled={busy}>Set up two-step sign-in</Button>
        </div>
      )}

      {setup && (
        <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qr} alt="QR code for your authenticator app" width={220} height={220} className="rounded-md border bg-white" />
          <div className="space-y-3">
            <p className="text-[13px] text-muted-foreground">Scan the code with your authenticator app, or enter this key by hand:</p>
            <code className="block break-all rounded bg-muted px-2 py-1 text-[13px]" data-testid="mfa-secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
            <div className="space-y-1">
              <Label htmlFor="mfa-confirm">Code from the app</Label>
              <Input id="mfa-confirm" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="w-40" />
            </div>
            <div className="flex gap-2">
              <Button onClick={confirm} disabled={busy || code.length !== 6}>Turn on</Button>
              <Button variant="ghost" onClick={() => setSetup(null)}>Cancel</Button>
            </div>
          </div>
        </div>
      )}

      {status.enabled && mode === "idle" && !codes && (
        <div className="space-y-2">
          <p className="text-[13px] text-muted-foreground">{status.recoveryCodesLeft} recovery code{status.recoveryCodesLeft === 1 ? "" : "s"} left.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => { setMode("regen"); setError(null); }}>New recovery codes</Button>
            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => { setMode("disable"); setError(null); }}>Turn off</Button>
          </div>
        </div>
      )}

      {status.enabled && mode !== "idle" && (
        <div className="space-y-3">
          {mode === "disable" && (
            <div className="space-y-1">
              <Label htmlFor="mfa-pass">Password</Label>
              <Input id="mfa-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="sm:w-64" />
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="mfa-code">Code from your app, or a recovery code</Label>
            <Input id="mfa-code" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="sm:w-64" />
          </div>
          <div className="flex gap-2">
            <Button variant={mode === "disable" ? "destructive" : "default"} onClick={mode === "disable" ? disable : regen} disabled={busy || !code}>{mode === "disable" ? "Turn off two-step sign-in" : "Make new codes"}</Button>
            <Button variant="ghost" onClick={() => { setMode("idle"); setCode(""); setPassword(""); }}>Cancel</Button>
          </div>
        </div>
      )}

      {error && <p className="text-[13px] text-destructive" role="alert">{error}</p>}
    </div>
  );
}
