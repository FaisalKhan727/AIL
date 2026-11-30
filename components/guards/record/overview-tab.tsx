"use client";
import Link from "next/link";
import { Panel, Pill, StatusPill, Stat } from "@/components/ops/kit";
import { formatPhoneAU } from "@/lib/utils";
import { fmtDateTime } from "@/lib/date";
import { Field, Fields, EMPLOYMENT_LABEL, auDay, fmtHours } from "./shared";
import type { GuardDetail, RecordData } from "./types";

export function ComplianceBadge({ level }: { level: "ok" | "warn" | "block" }) {
  if (level === "block") return <Pill tone="red">Not cleared to work</Pill>;
  if (level === "warn") return <Pill tone="amber">Cleared · attention</Pill>;
  return <Pill tone="green">Cleared to work</Pill>;
}

export function OverviewTab({ g, rec, onTab }: { g: GuardDetail; rec: RecordData | undefined; onTab: (t: string) => void }) {
  const p = rec?.period;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Stat label="Compliance" value={rec ? <ComplianceBadge level={rec.compliance.level} /> : "…"} sub={rec ? (rec.compliance.issues[0]?.message ?? "Licence verified and current") : undefined} />
        <Stat label={`Hours this ${p?.frequency === "FORTNIGHTLY" ? "fortnight" : "week"}`} value={p ? fmtHours(p.worked) : "…"} sub={p ? `${fmtHours(p.rostered)} rostered · ${auDay(p.start)}–${auDay(p.end)}` : undefined} />
        <Stat label="Last period" value={p ? fmtHours(p.previous.worked) : "…"} sub={p ? `${fmtHours(p.previous.approved)} approved` : undefined} />
        <Stat label="Pay rate" value={g.payRate ? `$${Number(g.payRate).toFixed(2)}` : "—"} sub="per hour" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Contact">
          <Fields>
            <Field label="Mobile"><a className="hover:underline" href={`tel:${g.phone}`}>{formatPhoneAU(g.phone)}</a></Field>
            <Field label="Email">{g.email ? <a className="hover:underline" href={`mailto:${g.email}`}>{g.email}</a> : "—"}</Field>
            <Field label="Home suburb">{g.homeSuburb || "—"}</Field>
          </Fields>
          <div className="mt-4 border-t pt-3">
            <div className="mb-1.5 text-[12px] font-medium text-muted-foreground">Emergency contacts</div>
            {!rec ? <p className="text-[13px] text-muted-foreground">Loading…</p> : rec.emergencyContacts.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">None recorded. {rec.hrAccess ? <button className="text-primary hover:underline" onClick={() => onTab("hr")}>Add in HR</button> : "The employee can add them in the staff app."}</p>
            ) : (
              <ul className="space-y-1 text-[13px]">
                {rec.emergencyContacts.map((c) => (
                  <li key={c.id}><span className="font-medium">{c.name}</span>{c.relationship ? <span className="text-muted-foreground"> ({c.relationship})</span> : null} · <a className="num hover:underline" href={`tel:${c.phone}`}>{c.phone}</a></li>
                ))}
              </ul>
            )}
          </div>
        </Panel>

        <Panel title="Employment">
          <Fields>
            <Field label="Status"><StatusPill status={g.active ? "ACTIVE" : "INACTIVE"} /></Field>
            <Field label="Employment type">{EMPLOYMENT_LABEL[g.employmentType] ?? g.employmentType}</Field>
            {rec?.hr && <Field label="Position">{rec.hr.positionTitle || "—"}</Field>}
            {rec?.hr && <Field label="Start date">{auDay(rec.hr.startDate)}</Field>}
            <Field label="Payroll ref">{g.payrollRef || "—"}</Field>
            <Field label="Contracted hours">{g.minWeeklyHours || g.maxWeeklyHours ? `${g.minWeeklyHours ?? 0}–${g.maxWeeklyHours ?? "any"} h/week` : "—"}</Field>
            <Field label="Supervisor">{g.isSupervisor ? "Yes" : "No"}</Field>
            <Field label="Permanent nights">{g.permanentNight ? "Yes" : "No"}</Field>
          </Fields>
          {g.notes && <p className="mt-3 border-t pt-3 text-[13px] text-muted-foreground">{g.notes}</p>}
        </Panel>
      </div>

      {rec?.hr && (
        <Panel title="HR at a glance" action={<button className="text-[13px] text-primary hover:underline" onClick={() => onTab("hr")}>Open HR</button>}>
          <div className="flex flex-wrap gap-2 text-[13px]">
            {rec.hr.onboarding
              ? <Pill tone={rec.hr.onboarding.complete ? "green" : rec.hr.onboarding.overdue ? "red" : "amber"}>Onboarding {rec.hr.onboarding.done}/{rec.hr.onboarding.total}{rec.hr.onboarding.overdue ? ` · ${rec.hr.onboarding.overdue} overdue` : ""}</Pill>
              : <Pill tone="grey">Onboarding not started</Pill>}
            {rec.hr.documentsExpiring > 0 && <Pill tone="amber">{rec.hr.documentsExpiring} document{rec.hr.documentsExpiring === 1 ? "" : "s"} expiring</Pill>}
            {rec.hr.visaState && rec.hr.visaState !== "CURRENT" && <Pill tone={rec.hr.visaState === "EXPIRED" ? "red" : "amber"}>Visa {rec.hr.visaState === "EXPIRED" ? "expired" : "expires"} {auDay(rec.hr.visaExpiry)}</Pill>}
            {rec.hr.awaitingAcknowledgement > 0 && <Pill tone="blue">{rec.hr.awaitingAcknowledgement} awaiting acknowledgement</Pill>}
          </div>
        </Panel>
      )}

      <Panel title="Upcoming shifts" action={<button className="text-[13px] text-primary hover:underline" onClick={() => onTab("schedule")}>All</button>}>
        {!rec ? <p className="text-[13px] text-muted-foreground">Loading…</p> : rec.upcoming.length === 0 ? <p className="text-[13px] text-muted-foreground">Nothing rostered in the next six weeks.</p> : (
          <ul className="divide-y text-[13px]">
            {rec.upcoming.slice(0, 5).map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0"><span className="block truncate font-medium">{s.site.name}</span><span className="num text-muted-foreground">{fmtDateTime(s.startAt)} · {fmtHours(s.hours)}</span></span>
                <StatusPill status={s.status} />
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <p className="text-[12px] text-muted-foreground">Employee since {auDay(g.createdAt)} in Vigilo. <Link className="hover:underline" href={`/timesheets`}>Timesheets</Link> · <Link className="hover:underline" href="/payroll">Payroll</Link></p>
    </div>
  );
}
