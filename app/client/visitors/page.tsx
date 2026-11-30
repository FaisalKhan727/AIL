"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { Tabs } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { Empty, PortalHeading, useFormat } from "@/components/client-portal/shell";

interface V { id: string; site: string; name: string; company: string | null; host: string | null; purpose: string | null; badgeNo: string | null; vehicleRego: string | null; signedInAt: string; signedOutAt: string | null }

export default function ClientVisitors() {
  const f = useFormat();
  const [tab, setTab] = React.useState<"now" | "log">("now");
  const { data, isLoading, isError, refetch } = useQuery<{ onSite: V[]; log: V[] }>({ queryKey: ["client-visitors"], queryFn: () => api(`/api/client/visitors`), refetchInterval: 60_000 });
  const rows = tab === "now" ? data?.onSite ?? [] : data?.log ?? [];
  return (
    <>
      <PortalHeading title="Visitors" description="Visitors our guards signed in at your locations: who is on site now and the last 7 days." />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: "now", label: "On site now", count: data?.onSite.length }, { key: "log", label: "Last 7 days", count: data?.log.length }]} />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={5} /> : rows.length === 0 ? <Empty>{tab === "now" ? "No visitors are signed in at your locations." : "No visitors in the last 7 days."}</Empty> : (
        <div className="overflow-x-auto rounded-lg border bg-card" data-testid="client-visitors">
          <table className="w-full text-[13px]">
            <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground"><tr><th className="h-9 px-3 font-medium">Visitor</th><th className="px-3 font-medium">Visiting</th><th className="px-3 font-medium">Location</th><th className="px-3 font-medium">In</th><th className="px-3 font-medium">Out</th></tr></thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id} className="border-t">
                  <td className="px-3 py-2"><span className="font-medium">{v.name}</span><span className="block text-muted-foreground">{[v.company, v.badgeNo && `badge ${v.badgeNo}`, v.vehicleRego].filter(Boolean).join(" · ")}</span></td>
                  <td className="px-3 py-2">{v.host ?? "—"}<span className="block text-muted-foreground">{v.purpose ?? ""}</span></td>
                  <td className="px-3 py-2">{v.site}</td>
                  <td className="num px-3 py-2">{f.dateTime(v.signedInAt)}</td>
                  <td className="num px-3 py-2">{v.signedOutAt ? f.time(v.signedOutAt) : "On site"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
