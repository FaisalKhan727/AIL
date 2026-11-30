"use client";
// Settings > Security: your own two-step sign-in, the company policy (owner)
// and who in the company has it on.
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { MfaPanel } from "@/components/platform/mfa-panel";

interface AdminRow { id: string; name: string; email: string; role: string; disabledAt: string | null; mfaEnabled?: boolean }

export function SecurityCard({ isOwner, selfId }: { isOwner: boolean; selfId?: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: settings } = useQuery<{ settings: Record<string, string> }>({ queryKey: ["settings"], queryFn: () => api(`/api/settings`) });
  const { data: admins = [] } = useQuery<AdminRow[]>({ queryKey: ["admins"], queryFn: () => api(`/api/admins`) });
  const required = settings?.settings.require_mfa === "true";

  async function setRequired(on: boolean) {
    try {
      await api(`/api/settings`, { method: "PATCH", body: JSON.stringify({ require_mfa: on ? "true" : "false" }) });
      toast({ title: on ? "Two-step sign-in is now required" : "Two-step sign-in is optional", description: on ? "Admins without it are asked to set it up on their next page." : undefined, variant: "success" });
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e) {
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  async function resetMfa(a: AdminRow) {
    if (!window.confirm(`Clear two-step sign-in for ${a.name}? They'll sign in with just their password${required ? " and be asked to set it up again" : ""}.`)) return;
    try {
      await api(`/api/admins/${a.id}`, { method: "PATCH", body: JSON.stringify({ resetMfa: true }) });
      toast({ title: "Two-step sign-in cleared", variant: "success" });
      qc.invalidateQueries({ queryKey: ["admins"] });
    } catch (e) {
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  const active = admins.filter((a) => !a.disabledAt);
  const withMfa = active.filter((a) => a.mfaEnabled).length;

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle>Security</CardTitle>
        <CardDescription>Two-step sign-in asks for a code from an authenticator app after the password.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <MfaPanel endpoint="/api/account/mfa" onEnabled={() => qc.invalidateQueries({ queryKey: ["admins"] })} />
        <div className="space-y-3 border-t pt-4">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" disabled={!isOwner} checked={required} onChange={(e) => setRequired(e.target.checked)} />
            <span>
              <span className="font-medium">Require two-step sign-in for every admin</span>
              <span className="block text-xs text-muted-foreground">Admins without it can&apos;t use the console until they set it up. Owner only; turn it on for yourself first.</span>
            </span>
          </label>
          <p className="text-[13px] text-muted-foreground">{withMfa} of {active.length} active admin{active.length === 1 ? "" : "s"} have it on.</p>
          {isOwner && (
            <ul className="divide-y rounded-md border text-[13px]">
              {active.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate">{a.name} <span className="text-muted-foreground">{a.email}</span></span>
                  <span className="flex items-center gap-2">
                    <span className={a.mfaEnabled ? "text-success" : "text-muted-foreground"}>{a.mfaEnabled ? "On" : "Off"}</span>
                    {a.mfaEnabled && a.id !== selfId && <Button size="sm" variant="ghost" onClick={() => resetMfa(a)}>Clear</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
