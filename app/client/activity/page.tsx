"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { OCCURRENCE_LABEL, type OccurrenceCategory } from "@/lib/field-ops/registers";
import { Empty, PortalHeading, useClientMe, useFormat } from "@/components/client-portal/shell";

interface Entry { id: string; site: string; category: OccurrenceCategory; text: string; occurredAt: string; author: string; hasPhoto: boolean }

export default function ClientActivity() {
  const f = useFormat();
  const { data: me } = useClientMe();
  const [siteId, setSiteId] = React.useState("");
  const [range, setRange] = React.useState<{ from: string; to: string }>({ from: "", to: "" });
  const qs = new URLSearchParams(Object.entries({ siteId, ...range }).filter(([, v]) => v) as [string, string][]);
  const { data, isLoading, isError, refetch } = useQuery<{ from: string; to: string; entries: Entry[] }>({ queryKey: ["client-activity", qs.toString()], queryFn: () => api(`/api/client/activity?${qs}`) });
  // Group by local day, newest first.
  const days = new Map<string, Entry[]>();
  for (const e of data?.entries ?? []) {
    const k = f.day(e.occurredAt);
    days.set(k, [...(days.get(k) ?? []), e]);
  }
  return (
    <>
      <PortalHeading title="Activity log" description="What our guards recorded at your locations: patrol notes, observations, deliveries, contractors and handovers, as they were logged." />
      <div className="mb-4 flex flex-wrap gap-2">
        <Select aria-label="Location" className="w-56" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
          <option value="">All your locations</option>
          {me?.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Input type="date" aria-label="From" className="w-40" value={range.from || data?.from || ""} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <Input type="date" aria-label="To" className="w-40" value={range.to || data?.to || ""} onChange={(e) => setRange({ ...range, to: e.target.value })} />
      </div>
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={6} /> : data.entries.length === 0 ? <Empty>Nothing was logged at your locations in this period.</Empty> : (
        <div className="space-y-4" data-testid="client-activity">
          {[...days.entries()].map(([day, list]) => (
            <section key={day}>
              <h2 className="mb-1.5 text-[13px] font-semibold">{day}</h2>
              <ul className="divide-y rounded-lg border bg-card">
                {list.map((e) => (
                  <li key={e.id} className="flex flex-col gap-1 px-4 py-2.5 text-[13px] sm:flex-row sm:gap-4" data-testid="activity-row">
                    <span className="num w-12 shrink-0 text-muted-foreground">{f.time(e.occurredAt)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{OCCURRENCE_LABEL[e.category] ?? e.category}</span><span className="text-muted-foreground"> · {e.site} · {e.author}</span>
                      <span className="mt-0.5 block whitespace-pre-line">{e.text}</span>
                      {e.hasPhoto && <a href={`/api/client/activity/${e.id}/photo`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[12px] text-cyan hover:underline"><Camera className="h-3.5 w-3.5" /> Photo</a>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
