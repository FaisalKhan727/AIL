// The client service report as an A4 document. No hooks and no "use client",
// so the console print route and the public /r/<token> link render it on the
// server from the same data (live, or an issued snapshot).
import * as React from "react";
import { dmy, formatAbn, type CompanyProfile, type InvoiceTemplate } from "@/lib/billing";
import type { ServiceReportData } from "@/lib/server/service-reports";

const n1 = (n: number) => n.toLocaleString("en-AU", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const pct = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("en-AU", { maximumFractionDigits: 1 })}%`);
const title = (s: string) => { const l = s.replace(/_/g, " ").toLowerCase(); return l.charAt(0).toUpperCase() + l.slice(1); };

function Section({ heading, accent, children, testId }: { heading: string; accent: string; children: React.ReactNode; testId?: string }) {
  return (
    <section className="mt-7 break-inside-avoid-page" data-testid={testId}>
      <h2 className="mb-2 border-b pb-1 text-[13px] font-semibold uppercase tracking-wide" style={{ color: accent, borderColor: accent }}>{heading}</h2>
      {children}
    </section>
  );
}

function Figure({ label, value, sub, testId }: { label: string; value: React.ReactNode; sub?: string; testId?: string }) {
  return (
    <div className="rounded border border-neutral-200 px-3 py-2">
      <div className="text-[11px] text-neutral-500">{label}</div>
      <div className="num text-[17px] font-semibold tabular-nums" data-testid={testId}>{value}</div>
      {sub && <div className="text-[11px] text-neutral-500">{sub}</div>}
    </div>
  );
}

const th = "border-b border-neutral-300 py-1 pr-2 text-left text-[11px] font-semibold text-neutral-600";
const td = "border-b border-neutral-100 py-1 pr-2 align-top";
const tdn = `${td} num text-right tabular-nums`;

export function ServiceReportView({ report: r, template, profile, logo, issued }: {
  report: ServiceReportData & object;
  template: InvoiceTemplate;
  profile: CompanyProfile;
  logo: string | null;
  issued?: { issuedAt: string; issuedBy: string } | null;
}) {
  const accent = template.accent;
  const supplier = profile.tradingName.trim() || profile.legalName.trim() || "Your security provider";
  const g = r.guarding;
  return (
    <article className="doc-sheet bg-white text-[12px] leading-[1.45] text-neutral-900" style={{ fontFamily: "var(--font-sans), system-ui, sans-serif" }} data-testid="service-report">
      <div className="h-1.5" style={{ background: accent }} />
      <div className="px-10 pb-10 pt-8">
        {/* A div, not a <header>: printed documents use .doc-header if they need one. */}
        <div className="flex items-start justify-between gap-8">
          <div className="min-w-0">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt={`${supplier} logo`} className="mb-3 max-h-16 max-w-[220px] object-contain" />
            ) : null}
            <div className="text-[15px] font-semibold">{supplier}</div>
            {profile.abn && <div>ABN {formatAbn(profile.abn)}</div>}
            {(profile.phone || profile.email) && <div className="text-neutral-700">{[profile.phone, profile.email].filter(Boolean).join(" · ")}</div>}
          </div>
          <div className="shrink-0 text-right">
            <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: accent }}>Service report</h1>
            <div className="mt-1 text-[14px] font-semibold">{r.client.name}</div>
            <div className="num" data-testid="report-period">{dmy(r.from)} to {dmy(r.to)}</div>
            <div className="mt-1 text-[11px] text-neutral-500">
              {issued ? `Issued ${dmy(issued.issuedAt.slice(0, 10))} by ${issued.issuedBy}` : `Prepared ${dmy(r.generatedAt.slice(0, 10))} · not yet issued`}
            </div>
          </div>
        </div>

        <p className="mt-4 text-neutral-700">
          {r.sites.length ? `Covers ${r.sites.length} location${r.sites.length === 1 ? "" : "s"}: ${r.sites.map((s) => s.name).join(", ")}.` : "No locations are linked to this client."}
          {" "}Times are {r.tz.replace(/_/g, " ")}. Every figure comes from the records kept during the period.
        </p>

        <Section heading="Guarding hours" accent={accent} testId="sec-guarding">
          <div className="grid grid-cols-4 gap-2">
            <Figure label="Hours rostered" value={n1(g.rosteredHours)} sub={`${g.shifts} shift${g.shifts === 1 ? "" : "s"}`} testId="fig-rostered" />
            <Figure label="Hours delivered" value={n1(g.deliveredHours)} sub={`${pct(g.deliveredPct)} of rostered`} testId="fig-delivered" />
            <Figure label="On-time starts" value={pct(g.onTimePct)} sub={`${g.onTime} of ${g.starts}, within ${r.graceMins} min`} testId="fig-ontime" />
            <Figure label="Unfilled shifts" value={g.unfilled} sub={g.noShows ? `${g.noShows} no-show${g.noShows === 1 ? "" : "s"}` : "No no-shows"} testId="fig-unfilled" />
          </div>
          {g.bySite.length > 0 && (
            <table className="mt-3 w-full border-collapse" data-testid="table-sites">
              <thead><tr><th className={th}>Location</th><th className={`${th} text-right`}>Shifts</th><th className={`${th} text-right`}>Rostered h</th><th className={`${th} text-right`}>Delivered h</th><th className={`${th} text-right`}>Delivered</th></tr></thead>
              <tbody>
                {g.bySite.map((s) => (
                  <tr key={s.siteId}><td className={td}>{s.name}</td><td className={tdn}>{s.shifts}</td><td className={tdn}>{n1(s.rosteredHours)}</td><td className={tdn}>{n1(s.deliveredHours)}</td><td className={tdn}>{pct(s.deliveredPct)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {g.byWeek.length > 1 && (
            <table className="mt-3 w-full border-collapse">
              <thead><tr><th className={th}>Week commencing</th><th className={`${th} text-right`}>Rostered h</th><th className={`${th} text-right`}>Delivered h</th></tr></thead>
              <tbody>{g.byWeek.map((w) => <tr key={w.week}><td className={td}>{dmy(w.week)}</td><td className={tdn}>{n1(w.rosteredHours)}</td><td className={tdn}>{n1(w.deliveredHours)}</td></tr>)}</tbody>
            </table>
          )}
        </Section>

        <Section heading="Incidents" accent={accent} testId="sec-incidents">
          {r.incidents.total === 0 ? <p className="text-neutral-600">No incidents were reported.</p> : (
            <>
              <p className="mb-2"><span className="num font-semibold" data-testid="fig-incidents">{r.incidents.total}</span> reported.
                {" "}By severity: {r.incidents.bySeverity.map((x) => `${title(x.key)} ${x.count}`).join(", ")}.
                {" "}By type: {r.incidents.byType.map((x) => `${x.key} ${x.count}`).join(", ")}.</p>
              <table className="w-full border-collapse">
                <thead><tr><th className={th}>Ref</th><th className={th}>When</th><th className={th}>Location</th><th className={th}>Type</th><th className={th}>Severity</th><th className={th}>Summary</th></tr></thead>
                <tbody>
                  {r.incidents.rows.map((i) => (
                    <tr key={i.id}><td className={`${td} font-mono text-[11px]`}>{i.ref}</td><td className={`${td} num whitespace-nowrap`}>{dmy(i.date)} {i.time}</td><td className={td}>{i.siteName}</td><td className={td}>{i.type}</td><td className={td}>{title(i.severity)}</td><td className={td}>{i.summary}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Section>

        <Section heading="Alarm response" accent={accent} testId="sec-alarms">
          {r.alarms.total === 0 ? <p className="text-neutral-600">No alarms were raised.</p> : (
            <>
              <div className="grid grid-cols-4 gap-2">
                <Figure label="Alarms" value={r.alarms.total} sub={r.alarms.falseAlarms ? `${r.alarms.falseAlarms} false alarm${r.alarms.falseAlarms === 1 ? "" : "s"}` : undefined} testId="fig-alarms" />
                <Figure label={`Attended within ${r.alarms.slaMins} min`} value={pct(r.alarms.withinSlaPct)} sub={`${r.alarms.withinSla} of ${r.alarms.attended} attended`} testId="fig-alarm-sla" />
                <Figure label="Average response" value={r.alarms.avgMins === null ? "—" : `${n1(r.alarms.avgMins)} min`} testId="fig-alarm-avg" />
                <Figure label="Not attended on site" value={r.alarms.notAttended} sub="Resolved remotely or still open" />
              </div>
              <table className="mt-3 w-full border-collapse">
                <thead><tr><th className={th}>Ref</th><th className={th}>When</th><th className={th}>Location</th><th className={th}>Type</th><th className={th}>Priority</th><th className={`${th} text-right`}>Response</th><th className={th}>Target</th></tr></thead>
                <tbody>
                  {r.alarms.rows.map((a) => (
                    <tr key={a.id}>
                      <td className={`${td} font-mono text-[11px]`}>{a.ref}</td><td className={`${td} num whitespace-nowrap`}>{dmy(a.date)} {a.time}</td><td className={td}>{a.siteName}</td><td className={td}>{a.type}</td><td className={td}>{title(a.priority)}</td>
                      <td className={tdn}>{a.responseMins === null ? "—" : `${n1(a.responseMins)} min`}</td>
                      <td className={td}>{a.withinSla === null ? "Not attended" : a.withinSla ? "Met" : "Missed"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Section>

        <Section heading="Mobile patrols" accent={accent} testId="sec-patrols">
          {r.patrols.jobs === 0 ? <p className="text-neutral-600">No patrols were due.</p> : (
            <>
              <div className="grid grid-cols-4 gap-2">
                <Figure label="Patrols" value={r.patrols.jobs} sub={`${r.patrols.completed} complete, ${r.patrols.partial} partial, ${r.patrols.missed} missed`} />
                <Figure label="Checkpoints scanned" value={`${r.patrols.scanned} / ${r.patrols.stops}`} testId="fig-patrol-scans" />
                <Figure label="Completion" value={pct(r.patrols.completionPct)} sub={`Target ${r.patrols.slaPct}%`} testId="fig-patrol-pct" />
                <Figure label="Target" value={r.patrols.metSla === null ? "—" : r.patrols.metSla ? "Met" : "Not met"} testId="fig-patrol-sla" />
              </div>
              {/* Checkpoint detail; reports issued before it existed don't have it. */}
              {(Boolean(r.patrols.lateTours) || Boolean(r.patrols.missedCheckpoints?.length) || r.patrols.avgGapMins != null) && (
                <p className="mt-2 text-[12px] text-neutral-700" data-testid="patrol-detail">
                  {r.patrols.lateTours ? `${r.patrols.lateTours} tour${r.patrols.lateTours === 1 ? "" : "s"} started late. ` : ""}
                  {r.patrols.avgGapMins != null ? `Average ${r.patrols.avgGapMins} min between checkpoints. ` : ""}
                  {r.patrols.missedCheckpoints?.length ? `Missed checkpoints: ${r.patrols.missedCheckpoints.map((m) => `${m.name}${m.count > 1 ? ` (${m.count})` : ""}`).join(", ")}.` : ""}
                </p>
              )}
              <table className="mt-3 w-full border-collapse">
                <thead><tr><th className={th}>Night</th><th className={th}>Run</th><th className={th}>Status</th><th className={`${th} text-right`}>Checkpoints</th></tr></thead>
                <tbody>{r.patrols.rows.map((j) => <tr key={j.id}><td className={`${td} num`}>{dmy(j.date)}</td><td className={td}>{j.run}</td><td className={td}>{title(j.status)}</td><td className={tdn}>{j.scanned} / {j.stopCount}</td></tr>)}</tbody>
              </table>
            </>
          )}
        </Section>

        <Section heading="Supervisor inspections" accent={accent} testId="sec-inspections">
          {r.inspections.total === 0 ? <p className="text-neutral-600">No inspections were carried out.</p> : (
            <>
              <p className="mb-2"><span className="num font-semibold" data-testid="fig-inspections">{r.inspections.total}</span> carried out, average score <span className="num font-semibold" data-testid="fig-inspection-avg">{r.inspections.avgScore}%</span>: {r.inspections.passed} passed, {r.inspections.attention} needed attention, {r.inspections.failed} failed.</p>
              <table className="w-full border-collapse">
                <thead><tr><th className={th}>Date</th><th className={th}>Location</th><th className={th}>Checklist</th><th className={th}>Inspector</th><th className={`${th} text-right`}>Score</th><th className={th}>Result</th><th className={`${th} text-right`}>Open actions</th></tr></thead>
                <tbody>
                  {r.inspections.rows.map((x) => (
                    <tr key={x.id}><td className={`${td} num`}>{dmy(x.date)}</td><td className={td}>{x.siteName}</td><td className={td}>{x.template}</td><td className={td}>{x.inspector}</td><td className={tdn}>{x.score}%</td><td className={td}>{title(x.result)}{x.criticalFailed ? " (critical item)" : ""}</td><td className={tdn}>{x.openActions}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Section>

        {/* Field operations (optional; older issued reports don't have it). */}
        {r.fieldOps?.activity && (
          <Section heading="Activity log" accent={accent} testId="sec-activity">
            {r.fieldOps.activity.total === 0 ? <p className="text-neutral-600">No occurrence book entries.</p> : (
              <>
                <p className="mb-2"><span className="num font-semibold" data-testid="fig-activity">{r.fieldOps.activity.total}</span> entries: {r.fieldOps.activity.byCategory.map((c) => `${c.count} ${c.label.toLowerCase()}`).join(", ")}.{r.fieldOps.activity.truncated ? " The latest 300 are listed." : ""}</p>
                <table className="w-full border-collapse">
                  <thead><tr><th className={th}>Date</th><th className={th}>Time</th><th className={th}>Location</th><th className={th}>Type</th><th className={th}>Entry</th><th className={th}>By</th></tr></thead>
                  <tbody>
                    {r.fieldOps.activity.rows.map((x) => (
                      <tr key={x.id}><td className={`${td} num`}>{dmy(x.date)}</td><td className={`${td} num`}>{x.time}</td><td className={td}>{x.siteName}</td><td className={td}>{x.category}</td><td className={`${td} whitespace-pre-line`}>{x.text}</td><td className={td}>{x.author}</td></tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </Section>
        )}
        {r.fieldOps && r.fieldOps.forms.length > 0 && (
          <Section heading="Checks and forms" accent={accent} testId="sec-forms">
            <table className="w-full border-collapse">
              <thead><tr><th className={th}>Date</th><th className={th}>Form</th><th className={th}>Location</th><th className={th}>Summary</th><th className={th}>By</th></tr></thead>
              <tbody>
                {r.fieldOps.forms.map((x) => (
                  <tr key={x.id}><td className={`${td} num`}>{dmy(x.date)} {x.time}</td><td className={td}>{x.form}</td><td className={td}>{x.siteName}</td><td className={td}>{x.summary}</td><td className={td}>{x.by}</td></tr>
                ))}
              </tbody>
            </table>
          </Section>
        )}

        <footer className="mt-8 border-t pt-2 text-[10.5px] text-neutral-500">
          On-time means clocked in no more than {r.graceMins} minutes after the rostered start; shifts whose times were entered by the office are not counted. Delivered hours are clock-in to clock-out, or the corrected worked times. Alarm response is trigger to a guard on scene.
        </footer>
      </div>
    </article>
  );
}
