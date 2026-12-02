"use client";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Panel, Pill, Stat, type Tone } from "@/components/ops/kit";
import { Empty, PortalHeading, StatGrid, useFormat } from "@/components/client-portal/shell";

interface Lic {
  id: string; type: string; typeLabel: string; security: boolean; state: string; expiryDate: string | null;
  status: "VALID" | "EXPIRING" | "EXPIRED"; verified: boolean; verifiedBy: "REGISTER" | "MANUAL" | null; verifiedAt: string | null; number: string | null;
}
interface Resp {
  showNumbers: boolean; showNames: boolean;
  guards: { guard: string; licences: Lic[] }[];
  totals: { guards: number; valid: number; expiring: number; expired: number; unverified: number; withoutLicence: number };
}
const STATUS: Record<Lic["status"], { label: string; tone: Tone }> = {
  VALID: { label: "Valid", tone: "green" },
  EXPIRING: { label: "Expiring", tone: "amber" },
  EXPIRED: { label: "Expired", tone: "red" },
};

export default function ClientLicences() {
  const f = useFormat();
  const { data, isLoading, isError, refetch } = useQuery<Resp>({ queryKey: ["client-licences"], queryFn: () => api(`/api/client/licences`) });
  return (
    <>
      <PortalHeading title="Licences" description="Licences and qualifications of the guards who worked at your locations in the last 30 days or are rostered there in the next 14." />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={8} /> : (
        <>
          <StatGrid>
            <Stat label="Guards" value={<span className="num">{data.totals.guards}</span>} />
            <Stat label="Security licences valid" value={<span className="num">{data.totals.valid}</span>} />
            <Stat label="Expiring within 60 days" value={<span className="num">{data.totals.expiring}</span>} tone={data.totals.expiring ? "text-warning" : undefined} />
            <Stat label="Expired" value={<span className="num">{data.totals.expired}</span>} tone={data.totals.expired ? "text-destructive" : undefined} />
          </StatGrid>
          {data.guards.length === 0 ? <Empty>No guards have worked at or are rostered at your locations in this period.</Empty> : (
            <div className="overflow-x-auto rounded-lg border bg-card">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground">
                  <tr>
                    <th className="h-9 px-3 font-medium">Guard</th><th className="px-3 font-medium">Licence</th><th className="px-3 font-medium">State</th>
                    {data.showNumbers && <th className="px-3 font-medium">Number</th>}
                    <th className="px-3 font-medium">Expires</th><th className="px-3 font-medium">Status</th><th className="px-3 font-medium">Verified</th>
                  </tr>
                </thead>
                <tbody>
                  {data.guards.flatMap((g) => (g.licences.length ? g.licences : [null]).map((l, i) => (
                    <tr key={`${g.guard}-${l?.id ?? "none"}`} className="h-11 border-t" data-testid="licence-row">
                      <td className="px-3 font-medium">{i === 0 ? g.guard : ""}</td>
                      {l ? (
                        <>
                          <td className="px-3" title={l.typeLabel}>{l.type}{!l.security && <span className="ml-1 text-[12px] text-muted-foreground">qualification</span>}</td>
                          <td className="px-3">{l.state}</td>
                          {data.showNumbers && <td className="num px-3" data-testid="licence-number">{l.number}</td>}
                          <td className="num px-3">{l.expiryDate ? f.ymd(l.expiryDate) : "No expiry"}</td>
                          <td className="px-3"><Pill tone={STATUS[l.status].tone}>{STATUS[l.status].label}</Pill></td>
                          <td className="px-3">{l.verified ? <span>{l.verifiedBy === "REGISTER" ? "Register check" : "Checked by us"}{l.verifiedAt ? <span className="text-muted-foreground"> · {f.date(l.verifiedAt)}</span> : null}</span> : <Pill tone="amber">Not yet verified</Pill>}</td>
                        </>
                      ) : <td className="px-3 text-muted-foreground" colSpan={data.showNumbers ? 6 : 5}>No licence on file</td>}
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
          )}
          <Panel title="What verified means" className="mt-4">
            <div className="space-y-1.5 text-[13px] text-muted-foreground">
              <p><span className="font-medium text-foreground">Register check:</span> we looked the licence up on the issuing state&apos;s public licence register and it matched the guard&apos;s details and expiry date.</p>
              <p><span className="font-medium text-foreground">Checked by us:</span> our office sighted the licence card or certificate and checked it against the guard&apos;s identity.</p>
              <p>Not yet verified means the guard has given us the details but the check isn&apos;t done yet. Expiring means it expires within 60 days; guards are reminded to renew. Licence documents and photos are never shared{data.showNumbers ? "" : ", and licence numbers aren't shown"}.</p>
            </div>
          </Panel>
        </>
      )}
    </>
  );
}
