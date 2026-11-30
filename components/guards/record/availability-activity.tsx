"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AvailabilityEditor } from "@/components/shared/availability-editor";
import { DataTable, Panel, StatusPill } from "@/components/ops/kit";
import { Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { fmtDateTime } from "@/lib/date";
import type { LeaveBalanceResult } from "@/lib/hr";
import { LeaveBalanceTiles, auDateTime, auDay } from "./shared";
import type { GuardDetail, RecordData } from "./types";

const LEAVE_LABEL: Record<string, string> = { ANNUAL: "Annual", PERSONAL: "Personal/carer's", UNPAID: "Unpaid", LONG_SERVICE: "Long service", OTHER: "Other" };

export function AvailabilityTab({ g, rec }: { g: GuardDetail; rec: RecordData | undefined }) {
  const bal = useQuery<{ enabled: boolean; balances: LeaveBalanceResult[]; nesNote: string }>({
    queryKey: ["guard-leave-balances", g.id],
    queryFn: () => api(`/api/guards/${g.id}/leave-balances`),
    enabled: Boolean(rec?.hrAccess),
  });
  return (
    <div className="space-y-4">
      <Panel title="Availability">
        <p className="mb-3 text-[13px] text-muted-foreground">What {g.firstName} has told you in the staff app. Rostering outside it shows a warning, not a block. You can change it here on their behalf.</p>
        <AvailabilityEditor endpoint={`/api/guards/${g.id}/availability`} />
      </Panel>
      {rec?.hrAccess && bal.data?.enabled && (
        <Panel title="Leave balances (estimate)">
          <LeaveBalanceTiles balances={bal.data.balances} />
          <p className="mt-2 text-[12px] text-muted-foreground">{bal.data.nesNote} Opening balances are set in the HR tab.</p>
        </Panel>
      )}
      <div>
        <div className="mb-2 flex items-center justify-between text-[13px]"><h3 className="font-semibold">Leave requests</h3><Link className="text-primary hover:underline" href="/requests">Requests</Link></div>
        {!rec ? <Skeleton rows={3} /> : (
          <DataTable
            rows={rec.leave}
            empty="No leave requests."
            cols={[
              { h: "Type", c: (l) => LEAVE_LABEL[l.type] ?? l.type },
              { h: "Dates", c: (l) => <span className="num">{auDay(l.startDate)}{l.endDate !== l.startDate ? `–${auDay(l.endDate)}` : ""}</span> },
              { h: "Status", c: (l) => <StatusPill status={l.status} /> },
              { h: "Note", c: (l) => <span className="text-muted-foreground">{l.note || "—"}</span> },
            ]}
          />
        )}
      </div>
    </div>
  );
}

interface Activity {
  auditVisible: boolean;
  events: { id: string; at: string; actorType: string; actorName: string | null; action: string; summary: string }[] | null;
  shiftChanges: { id: string; at: string; actor: string; action: string; summary: string }[];
}

export function ActivityTab({ g }: { g: GuardDetail }) {
  const q = useQuery<Activity>({ queryKey: ["guard-activity", g.id], queryFn: () => api(`/api/guards/${g.id}/activity`) });
  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-2 text-[13px] font-semibold">Record changes</h3>
        {!q.data ? <Skeleton rows={4} /> : !q.data.auditVisible ? (
          <p className="text-[13px] text-muted-foreground">The audit trail for this person is visible to owners and admins with HR access.</p>
        ) : (
          <DataTable
            rows={q.data.events ?? []}
            empty="Nothing recorded yet."
            cols={[
              { h: "When", c: (e) => <span className="num whitespace-nowrap">{auDateTime(e.at)}</span> },
              { h: "Who", c: (e) => e.actorName || e.actorType.toLowerCase() },
              { h: "What", c: (e) => e.summary },
            ]}
          />
        )}
      </div>
      <div>
        <h3 className="mb-2 text-[13px] font-semibold">Shift history</h3>
        {!q.data ? <Skeleton rows={3} /> : (
          <DataTable
            rows={q.data.shiftChanges}
            empty="No shift changes."
            cols={[
              { h: "When", c: (e) => <span className="num whitespace-nowrap">{auDateTime(e.at)}</span> },
              { h: "Who", c: (e) => e.actor },
              { h: "What", c: (e) => e.summary },
            ]}
          />
        )}
      </div>
      <div>
        <h3 className="mb-2 text-[13px] font-semibold">SMS log</h3>
        <DataTable
          rows={g.smsLogs}
          empty="No SMS yet."
          cols={[
            { h: "When", c: (l) => <span className="num whitespace-nowrap">{fmtDateTime(l.receivedAt)}</span> },
            { h: "Direction", c: (l) => (l.direction === "OUTBOUND" ? "Sent" : l.direction === "INBOUND" ? "Received" : l.direction) },
            { h: "Message", c: (l) => <span className="whitespace-pre-wrap text-[12px]">{l.body}</span> },
            { h: "Status", c: (l) => (l.status === "mock" ? <span className="text-[12px] font-medium text-warning">Mock</span> : l.status || "—") },
          ]}
        />
      </div>
    </div>
  );
}
