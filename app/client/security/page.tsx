"use client";
import { MfaPanel } from "@/components/platform/mfa-panel";

export default function ClientSecurityPage() {
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-title">Security</h1>
        <p className="mt-1 text-[14px] text-muted-foreground">Add a code from an authenticator app to your sign-in, so a stolen password isn&apos;t enough to get in.</p>
      </div>
      <div className="rounded-lg border bg-card p-4">
        <MfaPanel endpoint="/api/client/account/mfa" />
      </div>
    </div>
  );
}
