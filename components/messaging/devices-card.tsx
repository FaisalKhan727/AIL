"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtDateTime } from "@/lib/date";

interface Devices {
  sessions: { id: string; platform: string; deviceName: string | null; createdAt: string; lastUsedAt: string; expiresAt: string }[];
  devices: { id: string; platform: string; appVersion: string | null; lastSeenAt: string }[];
}

const PLATFORM: Record<string, string> = { IOS: "iPhone", ANDROID: "Android", WEB: "Web", OTHER: "App" };

/** Employee profile: where they're signed in to the native app, with sign-out. */
export function DevicesCard({ guardId }: { guardId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<Devices>({ queryKey: ["guard-devices", guardId], queryFn: () => api(`/api/guards/${guardId}/devices`) });
  const [busy, setBusy] = React.useState<string | null>(null);

  async function revoke(sessionId?: string) {
    if (!sessionId && !confirm("Sign this person out of the app on every device and stop notifications?")) return;
    setBusy(sessionId ?? "all");
    try {
      await api(`/api/guards/${guardId}/devices${sessionId ? `?session=${encodeURIComponent(sessionId)}` : ""}`, { method: "DELETE" });
      toast({ title: sessionId ? "Signed out of that device" : "Signed out everywhere", variant: "success" });
      qc.invalidateQueries({ queryKey: ["guard-devices", guardId] });
    } catch (e) {
      toast({ title: "Couldn't sign out", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(null);
    }
  }

  const sessions = q.data?.sessions ?? [];
  return (
    <Card className="mb-4" data-testid="devices-card">
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle>App sign-ins</CardTitle>
        {(sessions.length > 0 || (q.data?.devices.length ?? 0) > 0) && (
          <Button variant="outline" size="sm" onClick={() => revoke()} disabled={busy !== null}>Sign out everywhere</Button>
        )}
      </CardHeader>
      <CardContent>
        {q.isLoading ? <Skeleton rows={2} /> : !sessions.length ? (
          <p className="text-[13px] text-muted-foreground">Not signed in to the mobile app on any device.{q.data?.devices.length ? ` ${q.data.devices.length} device${q.data.devices.length === 1 ? "" : "s"} registered for notifications.` : ""}</p>
        ) : (
          <ul className="divide-y text-[13px]">
            {sessions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="font-medium">{s.deviceName || PLATFORM[s.platform] || s.platform}</span>
                  <span className="block text-muted-foreground">Signed in {fmtDateTime(s.createdAt)} · last used {fmtDateTime(s.lastUsedAt)}</span>
                </span>
                <Button variant="ghost" size="sm" onClick={() => revoke(s.id)} disabled={busy !== null}>Sign out</Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
