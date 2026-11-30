"use client";
import * as React from "react";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { VigiloMark, VigiloWordmark } from "@/components/shell/logo";
import { AU_STATES, type AuState } from "@/lib/payroll";
import { AU_TIMEZONES, PASSWORD_MIN, STATE_TZ, signupSchema } from "@/lib/signup";
import { TRIAL_DAYS } from "@/lib/plans";

const STATE_NAME: Record<AuState, string> = {
  VIC: "Victoria", NSW: "New South Wales", QLD: "Queensland", SA: "South Australia", WA: "Western Australia", TAS: "Tasmania", ACT: "Australian Capital Territory", NT: "Northern Territory",
};

type Form = { companyName: string; abn: string; state: AuState; timezone: string; ownerName: string; email: string; password: string; acceptTerms: boolean; website: string };

const selectCls = "h-9 w-full rounded-md border bg-background px-2 text-sm";

export function SignupForm({ termsUrl, privacyUrl }: { termsUrl: string | null; privacyUrl: string | null }) {
  const [f, setF] = React.useState<Form>({ companyName: "", abn: "", state: "VIC", timezone: STATE_TZ.VIC, ownerName: "", email: "", password: "", acceptTerms: false, website: "" });
  const [errors, setErrors] = React.useState<Partial<Record<keyof Form, string>>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState<{ email: string; devLink?: string; emailConfigured: boolean } | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const check = signupSchema.safeParse(f);
    if (!check.success) {
      const next: Partial<Record<keyof Form, string>> = {};
      for (const i of check.error.issues) next[i.path[0] as keyof Form] ??= i.message;
      setErrors(next);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const res = await fetch("/api/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(f) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const field = body?.details?.field as keyof Form | undefined;
        if (field) setErrors({ [field]: body.error });
        else setFormError(body?.error || "Sign-up didn't work. Try again.");
        return;
      }
      setDone({ email: check.data.email, devLink: body.devLink, emailConfigured: Boolean(body.emailConfigured) });
    } finally {
      setBusy(false);
    }
  }

  const err = (k: keyof Form) => errors[k] && <p className="text-xs text-destructive" id={`${k}-err`}>{errors[k]}</p>;

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto w-full max-w-md px-4 py-10">
        <Link href="/login" className="mb-8 flex items-center gap-2.5">
          <VigiloMark className="h-7 w-7" />
          <VigiloWordmark className="text-xl" />
        </Link>
        {done ? (
          <CheckEmail {...done} />
        ) : (
          <>
            <h1 className="text-title">Start your free trial</h1>
            <p className="mt-1 text-sm text-muted-foreground">{TRIAL_DAYS} days, no card needed. Set up rostering, timesheets and payroll for your security team.</p>
            <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
              <div className="space-y-1.5">
                <Label htmlFor="companyName">Company name</Label>
                <Input id="companyName" autoComplete="organization" value={f.companyName} onChange={(e) => set("companyName", e.target.value)} aria-invalid={!!errors.companyName} />
                {err("companyName")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="abn">ABN</Label>
                <Input id="abn" inputMode="numeric" placeholder="11 digits" value={f.abn} onChange={(e) => set("abn", e.target.value)} aria-invalid={!!errors.abn} />
                {err("abn")}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="state">State or territory</Label>
                  <select id="state" className={selectCls} value={f.state} onChange={(e) => { const s = e.target.value as AuState; setF((p) => ({ ...p, state: s, timezone: STATE_TZ[s] })); }}>
                    {AU_STATES.map((s) => <option key={s} value={s}>{STATE_NAME[s]}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="timezone">Timezone</Label>
                  <select id="timezone" className={selectCls} value={f.timezone} onChange={(e) => set("timezone", e.target.value)}>
                    {AU_TIMEZONES.map((t) => <option key={t} value={t}>{t.replace("Australia/", "").replace("_", " ")}</option>)}
                  </select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ownerName">Your name</Label>
                <Input id="ownerName" autoComplete="name" value={f.ownerName} onChange={(e) => set("ownerName", e.target.value)} aria-invalid={!!errors.ownerName} />
                {err("ownerName")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email">Work email</Label>
                <Input id="email" type="email" autoComplete="email" value={f.email} onChange={(e) => set("email", e.target.value)} aria-invalid={!!errors.email} />
                {err("email")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="password">Password</Label>
                <Input id="password" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set("password", e.target.value)} aria-invalid={!!errors.password} />
                <p className="text-xs text-muted-foreground">At least {PASSWORD_MIN} characters. A short sentence is easy to remember and hard to guess.</p>
                {err("password")}
              </div>
              {/* Honeypot: off-screen and skipped by keyboard and screen readers; bots fill it in. */}
              <div aria-hidden className="absolute -left-[10000px] h-px w-px overflow-hidden">
                <label htmlFor="website">Website</label>
                <input id="website" name="website" tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => set("website", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" id="acceptTerms" className="mt-0.5" checked={f.acceptTerms} onChange={(e) => set("acceptTerms", e.target.checked)} />
                  <span>
                    I accept the{" "}
                    {termsUrl ? <a href={termsUrl} target="_blank" rel="noreferrer" className="text-cyan hover:underline">terms of service</a> : "terms of service"}
                    {" "}and{" "}
                    {privacyUrl ? <a href={privacyUrl} target="_blank" rel="noreferrer" className="text-cyan hover:underline">privacy policy</a> : "privacy policy"}.
                  </span>
                </label>
                {(!termsUrl || !privacyUrl) && <p className="text-xs text-muted-foreground">The terms and privacy policy links appear here once this server sets TERMS_URL and PRIVACY_URL.</p>}
                {err("acceptTerms")}
              </div>
              {formError && <p className="text-sm text-destructive">{formError}</p>}
              <Button type="submit" className="w-full" disabled={busy}>{busy ? "Creating your account…" : "Create account"}</Button>
            </form>
            <p className="mt-6 text-sm text-muted-foreground">Already using Vigilo? <Link href="/login" className="text-cyan hover:underline">Sign in</Link></p>
          </>
        )}
      </div>
    </div>
  );
}

function CheckEmail({ email, devLink, emailConfigured }: { email: string; devLink?: string; emailConfigured: boolean }) {
  const [sent, setSent] = React.useState(false);
  async function resend() {
    await fetch("/api/signup/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resend: email }) });
    setSent(true);
  }
  return (
    <div>
      <h1 className="text-title">Check your email</h1>
      <p className="mt-2 text-sm text-muted-foreground">We sent a link to <span className="font-medium text-foreground">{email}</span>. Open it to confirm your address, then sign in. The link works for 48 hours.</p>
      <p className="mt-4 text-sm">
        Nothing arrived? Check your spam folder, or{" "}
        <button type="button" className="text-cyan hover:underline disabled:opacity-60" onClick={resend} disabled={sent}>{sent ? "sent again" : "send it again"}</button>.
      </p>
      {devLink && (
        <div className="mt-6 rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          <div className="font-medium text-foreground">Development only</div>
          {!emailConfigured && <p className="mt-1">No email provider is configured, so nothing was sent. The link is in the email log:</p>}
          <a href={devLink} className="mt-1 block break-all text-cyan hover:underline">{devLink}</a>
        </div>
      )}
    </div>
  );
}
