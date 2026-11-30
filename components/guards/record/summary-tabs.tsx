"use client";
// Training, Schedule and Timesheets & pay tabs: read-only views of records
// kept elsewhere, with links to where they're managed.
import Link from "next/link";
import { DataTable, Pill, StatusPill, Stat } from "@/components/ops/kit";
import { Skeleton } from "@/components/ui/states";
import { fmtDateTime } from "@/lib/date";
import { auDay, fmtHours } from "./shared";
import type { GuardDetail, RecordData } from "./types";

export function TrainingTab({ rec }: { rec: RecordData | undefined }) {
  if (!rec) return <Skeleton rows={4} />;
  const t = rec.training;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted-foreground">
        <span>{t.filter((e) => e.status === "PASSED" && !e.expired).length} of {t.length} courses passed and current. Certificates come from passed courses.</span>
        <Link className="text-primary hover:underline" href="/training">Manage training</Link>
      </div>
      <DataTable
        rows={t}
        empty="No courses assigned."
        cols={[
          { h: "Course", c: (e) => <span><span className="font-medium">{e.title}</span>{e.mandatory && <span className="ml-1.5 text-[12px] text-muted-foreground">Mandatory</span>}<span className="block text-[12px] text-muted-foreground">{e.category}</span></span> },
          { h: "Status", c: (e) => e.expired ? <Pill tone="red">Expired</Pill> : e.overdue ? <Pill tone="red">Overdue</Pill> : <StatusPill status={e.status} /> },
          { h: "Due", c: (e) => <span className="num">{auDay(e.dueAt)}</span> },
          { h: "Certificate", c: (e) => e.status === "PASSED" ? <span className="num">{auDay(e.completedAt)}{e.score !== null ? ` · ${e.score}%` : ""}{e.expiresAt ? ` · expires ${auDay(e.expiresAt)}` : ""}</span> : <span className="text-muted-foreground">{e.attempts ? `${e.attempts} attempt${e.attempts === 1 ? "" : "s"}` : "—"}</span> },
        ]}
      />
    </div>
  );
}

export function ScheduleTab({ g, rec }: { g: GuardDetail; rec: RecordData | undefined }) {
  if (!rec) return <Skeleton rows={4} />;
  return (
    <div className="space-y-4">
      <div>
        <div className="mb-2 flex items-center justify-between text-[13px]"><h3 className="font-semibold">Next six weeks</h3><Link className="text-primary hover:underline" href="/rosters">Open schedule</Link></div>
        <DataTable
          rows={rec.upcoming}
          empty="Nothing rostered."
          cols={[
            { h: "When", c: (s) => <span className="num whitespace-nowrap">{fmtDateTime(s.startAt)}</span> },
            { h: "Location", c: (s) => s.site.name },
            { h: "Hours", c: (s) => <span className="num">{fmtHours(s.hours)}</span> },
            { h: "Status", c: (s) => <span className="flex flex-wrap gap-1"><StatusPill status={s.status} />{!s.publishedAt && <Pill tone="grey">Draft</Pill>}</span> },
          ]}
        />
      </div>
      <div>
        <h3 className="mb-2 text-[13px] font-semibold">Recent shifts</h3>
        <DataTable
          rows={g.shifts}
          empty="No shifts."
          cols={[
            { h: "Start", c: (s) => <span className="num whitespace-nowrap">{fmtDateTime(s.startAt)}</span> },
            { h: "Location", c: (s) => s.site.name },
            { h: "Roster", c: (s) => s.roster.name },
            { h: "Status", c: (s) => <StatusPill status={s.status} /> },
          ]}
        />
      </div>
    </div>
  );
}

export function TimesheetsTab({ g, rec }: { g: GuardDetail; rec: RecordData | undefined }) {
  if (!rec) return <Skeleton rows={4} />;
  const p = rec.period;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Stat label="This period worked" value={fmtHours(p.worked)} sub={`${auDay(p.start)}–${auDay(p.end)}`} />
        <Stat label="This period approved" value={fmtHours(p.approved)} sub={`${fmtHours(p.rostered)} rostered`} />
        <Stat label="Last period approved" value={fmtHours(p.previous.approved)} sub={`${fmtHours(p.previous.worked)} worked`} />
        <Stat label="Pay rate" value={g.payRate ? `$${Number(g.payRate).toFixed(2)}` : "—"} sub={g.payrollRef ? `Payroll ref ${g.payrollRef}` : "No payroll ref"} />
      </div>
      <div className="flex flex-wrap gap-3 text-[13px]">
        <Link className="text-primary hover:underline" href="/timesheets">Approve timesheets</Link>
        <Link className="text-primary hover:underline" href="/payroll">Pay runs</Link>
      </div>
      <DataTable
        rows={rec.timesheets}
        empty="No worked shifts yet."
        cols={[
          { h: "Date", c: (t) => <span className="num whitespace-nowrap">{fmtDateTime(t.startAt)}</span> },
          { h: "Location", c: (t) => t.site },
          { h: "Hours", c: (t) => <span className="num">{fmtHours(t.hours)}</span> },
          { h: "Timesheet", c: (t) => <span className="flex flex-wrap gap-1"><StatusPill status={t.tsStatus} />{t.paid && <Pill tone="green">Paid</Pill>}</span> },
        ]}
      />
    </div>
  );
}
