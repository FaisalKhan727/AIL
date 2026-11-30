"use client";
import * as React from "react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Panel, Stat, useAct } from "@/components/ops/kit";
import { SafetyBoard, useSafetyBoard } from "@/components/field-ops/safety-board";
import { useFieldSettings } from "@/components/field-ops/use-field-settings";
import { WELFARE_INTERVALS } from "@/lib/field-ops/welfare";

const intervalLabel = (n: number) => (n % 60 === 0 ? `${n / 60} hour${n === 60 ? "" : "s"}` : `${n} min`);

function Settings() {
  const { data, save } = useFieldSettings();
  const act = useAct();
  const [form, setForm] = React.useState<Record<string, string>>({});
  const [sites, setSites] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    if (!data) return;
    const s = data.settings;
    setForm({ welfare_default_mins: s.welfare_default_mins ?? "0", welfare_remind_mins: s.welfare_remind_mins ?? "5", welfare_escalate_mins: s.welfare_escalate_mins ?? "10", safety_alert_phones: s.safety_alert_phones ?? "" });
    setSites(Object.fromEntries(data.sites.map((x) => [x.siteId, x.welfareIntervalMins === null ? "" : String(x.welfareIntervalMins)])));
  }, [data]);
  if (!data) return null;
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Panel title="Welfare check settings">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const changed = data.sites.filter((x) => (x.welfareIntervalMins === null ? "" : String(x.welfareIntervalMins)) !== (sites[x.siteId] ?? ""));
          act(() => save({
            settings: { welfare_default_mins: Number(form.welfare_default_mins), welfare_remind_mins: Number(form.welfare_remind_mins), welfare_escalate_mins: Number(form.welfare_escalate_mins), safety_alert_phones: form.safety_alert_phones },
            sites: changed.map((x) => ({ siteId: x.siteId, welfareIntervalMins: sites[x.siteId] === "" ? null : Number(sites[x.siteId]) })),
          }), "Safety settings saved");
        }}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="wdef">Default for all locations</Label>
            <Select id="wdef" value={form.welfare_default_mins ?? "0"} onChange={set("welfare_default_mins")} data-testid="welfare-default">
              <option value="0">Off</option>
              {WELFARE_INTERVALS.map((n) => <option key={n} value={n}>Every {intervalLabel(n)}</option>)}
            </Select>
            <p className="text-[12px] text-muted-foreground">Staff clocked in are asked to tap &quot;I&apos;m OK&quot; this often. Usually set per location below for lone-worker sites.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wphones">Safety contacts (texted)</Label>
            <Input id="wphones" placeholder="0412 345 678, 0498 765 432" value={form.safety_alert_phones ?? ""} onChange={set("safety_alert_phones")} />
            <p className="text-[12px] text-muted-foreground">Missed checks and panic alerts are texted here; empty uses the attendance alert numbers. Console users get a push notification on the mobile app.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wrem">Remind the worker after (minutes)</Label>
            <Input id="wrem" type="number" min={1} max={120} value={form.welfare_remind_mins ?? "5"} onChange={set("welfare_remind_mins")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wesc">Alert managers after (minutes)</Label>
            <Input id="wesc" type="number" min={2} max={240} value={form.welfare_escalate_mins ?? "10"} onChange={set("welfare_escalate_mins")} />
            <p className="text-[12px] text-muted-foreground">Counted from when the check was due. Always after the reminder.</p>
          </div>
        </div>
        <div>
          <div className="mb-1.5 text-[13px] font-medium">Per location</div>
          <div className="max-h-80 divide-y overflow-y-auto rounded-md border">
            {data.sites.map((x) => (
              <div key={x.siteId} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                <span className="flex-1 truncate">{x.name}</span>
                <Select aria-label={`Welfare checks at ${x.name}`} className="w-48" value={sites[x.siteId] ?? ""} onChange={(e) => setSites((s) => ({ ...s, [x.siteId]: e.target.value }))} data-testid={`welfare-site-${x.name}`}>
                  <option value="">Company default</option>
                  <option value="0">Off here</option>
                  {WELFARE_INTERVALS.map((n) => <option key={n} value={n}>Every {intervalLabel(n)}</option>)}
                </Select>
              </div>
            ))}
          </div>
        </div>
        <Button type="submit" data-testid="safety-save">Save</Button>
      </form>
    </Panel>
  );
}

export default function SafetyPage() {
  const { data, isError } = useSafetyBoard();
  return (
    <>
      <PageHeader title="Lone worker safety" description="Welfare check-ins for staff working alone, and panic alerts from the staff app. Refreshes every 15 seconds." />
      {isError ? <p className="rounded-lg border bg-card px-4 py-6 text-center text-[13px] text-muted-foreground">Safety features are part of security operations, which is switched off for your company.</p> : (
        <>
          {data && (
            <div className="mb-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-4">
              <Stat label="Open panic alerts" value={data.counts.openPanics} tone={data.counts.activePanics ? "text-destructive" : undefined} sub={`${data.counts.activePanics} not acknowledged`} />
              <Stat label="On welfare checks" value={data.counts.tracked} sub="Clocked in now" />
              <Stat label="Overdue" value={data.counts.overdue} tone={data.counts.overdue ? "text-warning" : undefined} sub={`${data.counts.escalated} escalated`} />
              <Stat label="Needs follow-up" value={data.counts.missedUnresolved} tone={data.counts.missedUnresolved ? "text-destructive" : undefined} sub="Missed checks, last 24 hours" />
            </div>
          )}
          <SafetyBoard />
          <Settings />
          <p className="mt-4 text-[12px] text-muted-foreground">Welfare checks and the panic button work in the staff app in a browser. Automatic man-down (no movement) detection needs the native app and is not available on the web. These tools support your own lone-worker procedures; they don&apos;t replace them.</p>
        </>
      )}
    </>
  );
}
