"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Check, Circle } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { useAct } from "@/components/ops/kit";
import { SHORTCUTS } from "@/components/shell/command-palette";

interface Steps { steps: { key: string; label: string; done: boolean; href: string }[] }

const GUIDES: { title: string; body: string; href: string }[] = [
  { title: "Rostering a week", body: "Create a roster for the week, add shifts per location, check the licence and overlap warnings, then publish. Employees are texted and confirm in the app.", href: "/rosters" },
  { title: "From clock-in to pay", body: "Employees clock in and out in the app. Approve their timesheets, then create a pay run: penalty rates, overtime, allowances and super are worked out from the award rules in Pay rules.", href: "/timesheets" },
  { title: "Keeping licences current", body: "Each employee's licences are checked against the register where one is available. Expiring licences raise alerts at 60, 30, 14 and 7 days, and an expired licence blocks rostering.", href: "/compliance" },
  { title: "Mandatory training", body: "Library courses are assigned to every employee automatically and completed as a quiz in the app. Add your own site inductions under Training.", href: "/training" },
  { title: "Invoicing clients", body: "Bill approved hours at each location's bill rate, record payments, and send invoices to Xero or export them for MYOB and QuickBooks.", href: "/invoicing" },
];

export default function HelpPage() {
  const act = useAct();
  const { data } = useQuery<Steps>({ queryKey: ["help-steps"], queryFn: () => api(`/api/help`) });
  const [kind, setKind] = React.useState("QUESTION");
  const [message, setMessage] = React.useState("");
  const done = data?.steps.filter((s) => s.done).length ?? 0;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (await act(() => api(`/api/help`, { method: "POST", body: JSON.stringify({ kind, message, page: document.referrer ? new URL(document.referrer).pathname : undefined }) }), "Sent to the Vigilo team", "We reply by email, usually within one business day.")) setMessage("");
  }

  return (
    <>
      <PageHeader title="Help and support" description="Setup progress, how the main workflows fit together, keyboard shortcuts, and a direct line to the Vigilo team." />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <section>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-section">Getting set up</h2>
              {data && <span className="num text-[12px] text-muted-foreground">{done} of {data.steps.length} done</span>}
            </div>
            <ol className="divide-y rounded-lg border bg-card">
              {(data?.steps ?? []).map((s) => (
                <li key={s.key} className="flex h-11 items-center gap-3 px-4 text-[13px]">
                  {s.done ? <Check className="h-4 w-4 text-success" strokeWidth={2} /> : <Circle className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />}
                  <span className={cn("flex-1", s.done && "text-muted-foreground")}>{s.label}</span>
                  {!s.done && <Button size="sm" variant="outline" asChild><Link href={s.href}>Start</Link></Button>}
                </li>
              ))}
            </ol>
            <p className="mt-2 text-[12px] text-muted-foreground">New company? The <Link href="/welcome" className="text-primary hover:underline">guided setup</Link> covers your profile, SMS, managers and pay rules too.</p>
          </section>
          <section>
            <h2 className="text-section mb-2">How it works</h2>
            <div className="divide-y rounded-lg border bg-card">
              {GUIDES.map((g) => (
                <div key={g.title} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3"><h3 className="text-cardtitle">{g.title}</h3><Link href={g.href} className="text-[12px] text-primary hover:underline">Open</Link></div>
                  <p className="mt-1 text-[13px] text-muted-foreground">{g.body}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
        <div className="space-y-6">
          <section>
            <h2 className="text-section mb-2">Contact support</h2>
            <form onSubmit={send} className="space-y-3 rounded-lg border bg-card p-4">
              <div className="space-y-1.5"><Label htmlFor="fb-kind">About</Label>
                <Select id="fb-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="QUESTION">A question</option><option value="PROBLEM">Something isn&apos;t working</option><option value="IDEA">An idea or request</option>
                </Select>
              </div>
              <div className="space-y-1.5"><Label htmlFor="fb-msg">Message</Label><Textarea id="fb-msg" rows={5} required minLength={5} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What were you trying to do, and what happened?" /></div>
              <Button type="submit" className="w-full">Send</Button>
            </form>
          </section>
          <section>
            <h2 className="text-section mb-2">Keyboard shortcuts</h2>
            <dl className="divide-y rounded-lg border bg-card px-4 text-[13px]">
              {SHORTCUTS.map(([k, d]) => <div key={k} className="flex items-center justify-between py-2"><dt className="text-muted-foreground">{d}</dt><dd><kbd className="kbd">{k}</kbd></dd></div>)}
            </dl>
          </section>
        </div>
      </div>
    </>
  );
}
