"use client";
// Staff app profile: the employee's own licence details (read-only) and
// leave balances, when the company shows them.
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/fetcher";
import type { LicenceStatus } from "@/lib/licences";
import type { LeaveBalanceResult } from "@/lib/hr";
import { LicenceStatusBadge, auDate, daysLabel } from "@/components/compliance/licence-status";

interface Lic { id: string; typeLabel: string; number: string; state: string; issueDate: string | null; expiryDate: string | null; daysLeft: number | null; status: LicenceStatus; verifiedAt: string | null }

const hrs = (n: number | null) => (n === null ? "—" : `${(Math.round(n * 10) / 10).toLocaleString("en-AU")} h`);

export function MyHrSection() {
  const lic = useQuery<Lic[]>({ queryKey: ["m-licences"], queryFn: () => api(`/api/m/licences`) });
  const leave = useQuery<{ enabled: boolean; balances: LeaveBalanceResult[] }>({ queryKey: ["m-leave-balances"], queryFn: () => api(`/api/m/leave-balances`) });
  return (
    <>
      <section className="rounded-lg border bg-card p-4" aria-labelledby="my-licences">
        <div className="mb-2 flex items-center justify-between">
          <h2 id="my-licences" className="eyebrow">My licences</h2>
          <Link href="/m/licences" className="text-xs font-medium text-primary">Upload new</Link>
        </div>
        {!lic.data ? <p className="text-sm text-muted-foreground">Loading…</p> : lic.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No licences on file. Upload a photo of your security licence.</p>
        ) : (
          <ul className="space-y-3">
            {lic.data.map((l) => (
              <li key={l.id} className="text-sm" data-testid="my-licence">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{l.typeLabel}</span>
                  <LicenceStatusBadge status={l.status} />
                </div>
                <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                  <dt>Number</dt><dd className="text-right font-mono text-foreground">{l.number} {l.state}</dd>
                  <dt>Issued</dt><dd className="text-right">{auDate(l.issueDate)}</dd>
                  <dt>Expires</dt><dd className="text-right">{auDate(l.expiryDate)}{l.daysLeft !== null && l.daysLeft <= 60 ? ` (${daysLabel(l.daysLeft)})` : ""}</dd>
                </dl>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">Details are checked by the office. If something is wrong, upload a new photo or tell the office.</p>
      </section>

      {leave.data?.enabled && leave.data.balances.length > 0 && (
        <section className="rounded-lg border bg-card p-4">
          <h2 className="eyebrow mb-2">My leave balances</h2>
          <dl className="space-y-1 text-sm">
            {leave.data.balances.map((b) => (
              <div key={b.type} className="flex justify-between gap-3"><dt className="text-muted-foreground">{b.type === "ANNUAL" ? "Annual leave" : "Personal/carer's leave"}</dt><dd className="font-medium tabular-nums">{hrs(b.balance)}</dd></div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">An estimate. Your payslip is the official balance.</p>
        </section>
      )}
    </>
  );
}
