"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { Select } from "@/components/ui/select";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Pill, type Tone } from "@/components/ops/kit";
import { Empty, PortalHeading, hrs, useClientMe, useFormat } from "@/components/client-portal/shell";

interface RShift { id: string; siteId: string; site: string; start: string; end: string; hours: number; role: string | null; status: string; guard: string | null; licenceVerified: boolean }

const TONE: Record<string, Tone> = { "To be assigned": "amber", Rostered: "grey", Confirmed: "blue", "On duty": "green", Completed: "green", "Not worked": "red" };

export default function ClientRoster() {
  const f = useFormat();
  const { data: me } = useClientMe();
  const [days, setDays] = React.useState(14);
  const [site, setSite] = React.useState("");
  const { data, isLoading, isError, refetch } = useQuery<{ shifts: RShift[]; showNames: boolean }>({ queryKey: ["client-roster", days], queryFn: () => api(`/api/client/roster?days=${days}`) });
  const shifts = (data?.shifts ?? []).filter((s) => !site || s.siteId === site);
  const byDay = React.useMemo(() => {
    const m = new Map<string, RShift[]>();
    for (const s of shifts) { const k = f.day(s.start); m.set(k, [...(m.get(k) ?? []), s]); }
    return Array.from(m.entries());
  }, [shifts, f]);
  const total = shifts.reduce((n, s) => n + s.hours, 0);

  return (
    <>
      <PortalHeading
        title="Roster"
        description="Upcoming shifts at your locations. Verified means we've checked the guard's security licence and it's current."
        action={
          <div className="flex flex-wrap gap-2">
            <Select aria-label="Location" value={site} onChange={(e) => setSite(e.target.value)} className="h-9 w-48">
              <option value="">All locations</option>
              {me?.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Select aria-label="Period" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="h-9 w-36">
              <option value="7">Next 7 days</option><option value="14">Next 14 days</option><option value="28">Next 4 weeks</option>
            </Select>
          </div>
        }
      />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={8} /> : shifts.length === 0 ? <Empty>No shifts rostered at your locations in this period.</Empty> : (
        <>
          <p className="mb-3 text-[13px] text-muted-foreground"><span className="num font-semibold text-foreground">{shifts.length}</span> shifts · <span className="num">{hrs(total)}</span> rostered</p>
          <div className="space-y-4">
            {byDay.map(([day, list]) => (
              <section key={day}>
                <h2 className="eyebrow mb-1.5">{day}</h2>
                <div className="divide-y rounded-lg border bg-card">
                  {list.map((s) => (
                    <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]" data-testid="roster-row">
                      <div className="num w-28 font-medium">{f.time(s.start)}–{f.time(s.end)}</div>
                      <div className="min-w-0 flex-1 max-sm:basis-full"><div className="font-medium">{s.site}</div><div className="text-muted-foreground">{s.role || "Security officer"} · <span className="num">{hrs(s.hours)}</span></div></div>
                      <div className="flex w-44 items-center gap-1.5" data-testid="roster-guard">
                        {s.guard ? <span>{s.guard}</span> : <span className="text-muted-foreground">Not yet assigned</span>}
                        {s.licenceVerified && <span className="inline-flex items-center gap-0.5 text-[12px] text-success" title="Security licence verified"><ShieldCheck className="h-3.5 w-3.5" />Verified</span>}
                      </div>
                      <div className="w-28"><Pill tone={TONE[s.status] ?? "grey"}>{s.status}</Pill></div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
