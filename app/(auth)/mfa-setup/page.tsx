"use client";
// Where the console sends an admin whose company requires two-step sign-in
// and who hasn't set it up (app/(dashboard)/layout.tsx, lib/api.ts).
import { signOut } from "next-auth/react";
import { VigiloMark, VigiloWordmark } from "@/components/shell/logo";
import { MfaPanel } from "@/components/platform/mfa-panel";
import { Button } from "@/components/ui/button";

export default function MfaSetupPage() {
  return (
    <div className="min-h-screen bg-background px-4 py-10">
      <div className="mx-auto w-full max-w-xl">
        <div className="mb-8 flex items-center gap-2.5">
          <VigiloMark className="h-7 w-7" />
          <VigiloWordmark className="text-xl" />
        </div>
        <h1 className="text-title">Set up two-step sign-in</h1>
        <p className="mt-1 text-[14px] text-muted-foreground">Your company requires a code from an authenticator app as well as your password. Set it up to continue to the console.</p>
        <div className="mt-6 rounded-lg border bg-card p-4">
          <MfaPanel endpoint="/api/account/mfa" onEnabled={() => { window.location.href = "/dashboard"; }} />
        </div>
        <div className="mt-6 flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => { window.location.href = "/dashboard"; }}>Continue to the console</Button>
          <Button variant="ghost" onClick={() => signOut({ callbackUrl: "/login" })}>Sign out</Button>
        </div>
      </div>
    </div>
  );
}
