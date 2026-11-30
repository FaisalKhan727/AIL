"use client";
import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VigiloMark, VigiloWordmark } from "@/components/shell/logo";

export default function VerifyPage() {
  return (
    <Suspense fallback={<div className="grid min-h-screen place-items-center text-sm text-muted-foreground">Checking your link…</div>}>
      <Verify />
    </Suspense>
  );
}

// The token is confirmed by a POST from this page (not on GET), so link
// scanners in mail filters don't use it up.
function Verify() {
  const token = useSearchParams().get("token") ?? "";
  const [state, setState] = React.useState<{ kind: "checking" } | { kind: "ok"; email: string } | { kind: "error"; message: string }>({ kind: "checking" });
  const [email, setEmail] = React.useState("");
  const [resent, setResent] = React.useState(false);
  const ran = React.useRef(false);

  React.useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    if (!token) { setState({ kind: "error", message: "This link is missing its code. Open the link from your email again." }); return; }
    fetch("/api/signup/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })
      .then(async (r) => {
        const b = await r.json().catch(() => ({}));
        setState(r.ok ? { kind: "ok", email: b.email } : { kind: "error", message: b.error || "That link didn't work." });
      })
      .catch(() => setState({ kind: "error", message: "Couldn't reach Vigilo. Check your connection and reload." }));
  }, [token]);

  async function resend(e: React.FormEvent) {
    e.preventDefault();
    await fetch("/api/signup/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resend: email }) });
    setResent(true);
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto w-full max-w-md px-4 py-10">
        <div className="mb-8 flex items-center gap-2.5"><VigiloMark className="h-7 w-7" /><VigiloWordmark className="text-xl" /></div>
        {state.kind === "checking" && <p className="text-sm text-muted-foreground">Checking your link…</p>}
        {state.kind === "ok" && (
          <div>
            <h1 className="text-title">Email confirmed</h1>
            <p className="mt-2 text-sm text-muted-foreground">{state.email} is confirmed. Sign in to set up your company.</p>
            <Button asChild className="mt-6 w-full"><Link href="/login?verified=1&callbackUrl=%2Fwelcome">Sign in</Link></Button>
          </div>
        )}
        {state.kind === "error" && (
          <div>
            <h1 className="text-title">Link not valid</h1>
            <p className="mt-2 text-sm text-muted-foreground">{state.message}</p>
            {resent ? (
              <p className="mt-6 text-sm">If that email is waiting for confirmation, a new link is on its way.</p>
            ) : (
              <form onSubmit={resend} className="mt-6 flex gap-2">
                <Input type="email" required placeholder="Your email" aria-label="Your email" value={email} onChange={(e) => setEmail(e.target.value)} />
                <Button type="submit" variant="outline">Send new link</Button>
              </form>
            )}
            <p className="mt-6 text-sm text-muted-foreground"><Link href="/login" className="text-cyan hover:underline">Back to sign in</Link></p>
          </div>
        )}
      </div>
    </div>
  );
}
