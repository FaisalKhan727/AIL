"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { Panel } from "@/components/ops/kit";

interface WelcomeStep { key: string; label: string; done: boolean; href: string; detail?: string; links?: { label: string; href: string }[]; ack?: boolean; optional?: boolean }
interface WelcomeResp { steps: WelcomeStep[]; done: number; total: number; dismissed: boolean; canEdit?: boolean }

export default function WelcomePage() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<WelcomeResp>({ queryKey: ["welcome"], queryFn: () => api(`/api/welcome`) });
  const [busy, setBusy] = React.useState<string | null>(null);

  async function update(key: string, body: unknown) {
    setBusy(key);
    try {
      const next = await api<WelcomeResp>(`/api/welcome`, { method: "POST", body: JSON.stringify(body) });
      qc.setQueryData(["welcome"], (old: WelcomeResp | undefined) => ({ ...old, ...next }));
    } finally {
      setBusy(null);
    }
  }

  const pct = data ? Math.round((data.done / data.total) * 100) : 0;
  return (
    <>
      <PageHeader title="Welcome to Vigilo" description="A few steps to get your company ready. Progress updates as you add real records." />
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {data && (
        <div className="max-w-3xl space-y-4">
          <div>
            <div className="flex items-baseline justify-between text-sm">
              <span>{data.done === data.total ? "All done. Your company is set up." : `${data.done} of ${data.total} done`}</span>
              <span className="num text-muted-foreground">{pct}%</span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Setup progress">
              <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <Panel title="Setup checklist">
            <ol className="divide-y" data-testid="welcome-steps">
              {data.steps.map((s) => (
                <li key={s.key} className="flex gap-3 py-3" data-step={s.key} data-done={s.done ? "true" : "false"}>
                  {s.done ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Done" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-label="Not done" />}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <Link href={s.href} className={cn("text-sm font-medium hover:underline", s.done && "text-muted-foreground")}>{s.label}</Link>
                      {s.optional && <span className="text-xs text-muted-foreground">Optional</span>}
                    </div>
                    {s.detail && <p className="mt-0.5 text-[13px] text-muted-foreground">{s.detail}</p>}
                    {s.links && (
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
                        {s.links.map((l) => <Link key={l.href} href={l.href} className="text-cyan hover:underline">{l.label}</Link>)}
                      </div>
                    )}
                  </div>
                  {s.ack && data.canEdit && (
                    <Button size="sm" variant="outline" className="shrink-0" disabled={busy !== null} onClick={() => update(s.key, { ack: s.key, done: !s.done })}>
                      {s.done ? "Undo" : "Mark as reviewed"}
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          </Panel>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Button asChild size="sm"><Link href="/dashboard">Go to the overview</Link></Button>
            {data.canEdit && (
              <button type="button" className="text-muted-foreground hover:underline" disabled={busy !== null} onClick={() => update("dismiss", { dismissed: !data.dismissed })}>
                {data.dismissed ? "Show the setup banner again" : "Hide the setup banner"}
              </button>
            )}
            <span className="text-muted-foreground">This list is also under <Link href="/help" className="text-cyan hover:underline">Help and support</Link>.</span>
          </div>
        </div>
      )}
    </>
  );
}
