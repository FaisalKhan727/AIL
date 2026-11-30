"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeftRight, CalendarClock, CalendarPlus, ChevronRight, Coffee, LocateFixed, MapPin, Palmtree, Phone, QrCode } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { cn } from "@/lib/utils";
import type { ComplianceResult } from "@/lib/licences";
import { type GuardShift, breakMinutes, shiftAction, shiftWhen, useElapsed, withPending } from "@/components/guard-app/shift-bits";
import { SAVED_OFFLINE_MESSAGE, useQueuedOps } from "@/components/guard-app/offline";
import { formatDistance } from "@/lib/attendance/geo";
import type { AttendanceOp } from "@/lib/attendance/rules";

/** Shown wherever the app is about to take a location fix. */
const LOCATION_NOTICE = "Your location is checked once when you clock in and out, to confirm you're at the site. It isn't tracked during the shift.";

function LocationNotice({ shift }: { shift: GuardShift }) {
  if (!shift.siteChecksLocation) return null;
  return (
    <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground" data-testid="location-notice">
      <LocateFixed className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {LOCATION_NOTICE}
    </p>
  );
}

const DONE: Record<AttendanceOp, string> = { "clock-in": "Clocked in", "clock-out": "Clocked out", "break-start": "Break started", "break-end": "Break ended" };

interface Me {
  guard: { firstName: string };
  companyName: string;
  compliance: ComplianceResult;
  pendingCount: number;
  activeShift: GuardShift | null;
  upcoming: GuardShift[];
}

function SiteLine({ shift }: { shift: GuardShift }) {
  return (
    <div className="mt-3 space-y-1.5 text-sm text-muted-foreground">
      <a
        className="flex items-start gap-2 hover:text-foreground"
        href={`https://maps.google.com/?q=${encodeURIComponent(shift.site.address)}`}
        target="_blank"
        rel="noreferrer"
      >
        <MapPin className="mt-0.5 h-4 w-4 shrink-0" /> {shift.site.address}
      </a>
      {shift.site.contactPhone && (
        <a className="flex items-center gap-2 hover:text-foreground" href={`tel:${shift.site.contactPhone}`}>
          <Phone className="h-4 w-4 shrink-0" /> {shift.site.contactName || "Site contact"} · {shift.site.contactPhone}
        </a>
      )}
    </div>
  );
}

export default function GuardHome() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery<Me>({ queryKey: ["m-me"], queryFn: () => api(`/api/m/me`), refetchInterval: 30_000 });
  const [busy, setBusy] = React.useState<AttendanceOp | null>(null);
  const queue = useQueuedOps();
  // What the screen shows includes actions saved on this phone but not yet sent.
  const serverActive = data?.activeShift ? withPending(data.activeShift, queue) : null;
  const upcoming = (data?.upcoming ?? []).map((s) => withPending(s, queue));
  const pendingIn = upcoming.find((s) => s.onShift);
  const active = serverActive?.onShift ? serverActive : pendingIn ?? null;
  const justOut = !active && serverActive && serverActive.pendingOps?.some((o) => o.op === "clock-out") ? serverActive : null;
  const elapsed = useElapsed(active?.clockInAt ?? null);
  // An alarm dispatch outranks everything else on this screen.
  const open = useQuery<{ shifts: { id: string }[] }>({ queryKey: ["m-open-shifts"], queryFn: () => api(`/api/m/open-shifts`), refetchInterval: 60_000 });
  const swaps = useQuery<{ incoming: { id: string }[] }>({ queryKey: ["m-swaps"], queryFn: () => api(`/api/m/swaps`), refetchInterval: 60_000 });
  const work = useQuery<{ dispatches: { id: string; type: string; site: { name: string } }[] }>({ queryKey: ["m-work"], queryFn: () => api(`/api/m/work`), refetchInterval: 15_000 });
  // Field operations: post orders to acknowledge before clocking in at a site.
  const postOrders = useQuery<{ pendingSiteIds: string[] }>({ queryKey: ["m-post-orders", "pending"], queryFn: () => api(`/api/m/post-orders`), refetchInterval: 120_000 });

  async function clock(shift: GuardShift, action: AttendanceOp) {
    if (action === "clock-out" && !confirm("Clock out and end this shift?")) return;
    setBusy(action);
    try {
      const r = await shiftAction(shift.id, action, { siteName: shift.site.name });
      if (r.queued) {
        toast({ title: `${DONE[action]} · saved on this phone`, description: `${SAVED_OFFLINE_MESSAGE}.`, variant: "success" });
      } else {
        const isClock = action === "clock-in" || action === "clock-out";
        const g = r.geo;
        const where = !isClock
          ? shift.site.name
          : g?.checked && g.onSite === false && g.distanceM != null
            ? `${shift.site.name} · recorded as off site (${formatDistance(g.distanceM)} away). Your supervisor will see this.`
            : r.located ? `${shift.site.name} · location checked` : `${shift.site.name} · no location (permission off)`;
        toast({ title: DONE[action], description: where, variant: g?.onSite === false && g.checked ? "default" : "success" });
      }
      await qc.invalidateQueries({ queryKey: ["m-me"] });
      qc.invalidateQueries({ queryKey: ["m-shifts"] });
    } catch (e) {
      toast({ title: "Couldn't do that", description: e instanceof Error ? e.message : "", variant: "error" });
      if (action === "clock-in") qc.invalidateQueries({ queryKey: ["m-post-orders"] });
    } finally {
      setBusy(null);
    }
  }

  if (isLoading || !data) return <p className="text-muted-foreground">Loading…</p>;

  const next = upcoming.find((s) => s.id !== active?.id && !s.clockOutAt);
  const today = fmtInTz(new Date(), "EEEE d MMMM");

  return (
    <div className="space-y-4">
      <div>
        <div className="eyebrow">{today} · {data.companyName}</div>
        <h1 className="mt-1 font-display text-2xl font-bold">Hi {data.guard.firstName}</h1>
      </div>

      {work.data?.dispatches.map((d) => (
        <Link key={d.id} href="/m/work" className="alarm-critical flex items-center gap-3 rounded-lg border p-3.5 text-sm">
          <AlertTriangle className="h-5 w-5 shrink-0 text-red-800" />
          <span className="flex-1"><span className="block font-semibold">Alarm dispatch: {d.type}</span><span className="block opacity-90">{d.site.name} — tap to respond</span></span>
          <ChevronRight className="h-4 w-4 shrink-0" />
        </Link>
      ))}

      {data.compliance.level !== "ok" && (
        <Link
          href="/m/licences"
          className={cn("flex items-start gap-3 rounded-lg border p-3 text-sm", data.compliance.level === "block" ? "notice-danger" : "notice-warn")}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">
            <span className="font-medium">
              {data.compliance.level === "block" ? "You can't be rostered right now" : "A licence needs attention"}
            </span>
            <span className="block opacity-90">{data.compliance.issues[0]?.message}</span>
          </span>
          <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" />
        </Link>
      )}

      {active ? (
        <section className="rounded-lg border border-success/50 bg-success/[0.07] p-4">
          <div className="flex items-center gap-2 text-success">
            <span className="dot live" />
            <span className="eyebrow !text-success">On shift</span>
          </div>
          <div className="num mt-2 text-[40px] font-medium leading-none" aria-live="off">{elapsed}</div>
          <div className="mt-3 text-base font-semibold">{active.site.name}</div>
          <div className="text-sm text-muted-foreground">
            Rostered {shiftWhen(active).time}{active.role ? ` · ${active.role}` : ""} · in at {fmtInTz(active.clockInAt as string, "HH:mm")}
          </div>
          <SiteLine shift={active} />
          {active.pendingOps?.length ? (
            <p className="mt-3 rounded-md bg-warning/10 p-2 text-xs" data-testid="pending-note">{SAVED_OFFLINE_MESSAGE}.</p>
          ) : null}
          {active.onBreak ? (
            <div className="mt-4 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="on-break">
              <div className="flex items-center gap-2 font-medium"><Coffee className="h-4 w-4" /> On a break since {fmtInTz(active.breaks.find((b) => !b.endAt)?.startAt ?? new Date(), "HH:mm")}</div>
              <Button className="mt-3 h-11 w-full" disabled={busy !== null || !active.canEndBreak} onClick={() => clock(active, "break-end")}>
                {busy === "break-end" ? "Ending break…" : "End break"}
              </Button>
            </div>
          ) : (
            <Button variant="outline" className="mt-4 h-11 w-full" disabled={busy !== null || !active.canStartBreak} onClick={() => clock(active, "break-start")}>
              <Coffee className="h-4 w-4" /> {busy === "break-start" ? "Starting break…" : "Start break"}
            </Button>
          )}
          {active.breaks.length > 0 && (
            <p className="num mt-2 text-xs text-muted-foreground" data-testid="break-summary">
              Breaks: {active.breaks.map((b) => `${fmtInTz(b.startAt, "HH:mm")}–${b.endAt ? fmtInTz(b.endAt, "HH:mm") : "now"}`).join(", ")} · {breakMinutes(active.breaks)} min
            </p>
          )}
          <Button
            variant="outline"
            className="mt-3 h-12 w-full border-success/50 text-base"
            disabled={busy !== null || !active.canClockOut}
            onClick={() => clock(active, "clock-out")}
          >
            {busy === "clock-out" ? "Clocking out…" : "Clock out"}
          </Button>
          {!active.canClockOut && <p className="mt-2 text-xs text-muted-foreground">This shift ended a while ago. Ask the office to close it.</p>}
          <LocationNotice shift={active} />
        </section>
      ) : justOut ? (
        <section className="rounded-lg border border-warning/40 bg-warning/[0.07] p-4" data-testid="clocked-out-pending">
          <div className="eyebrow">Clocked out · {justOut.site.name}</div>
          <p className="mt-2 text-sm">{SAVED_OFFLINE_MESSAGE}.</p>
        </section>
      ) : next ? (
        <section className="rounded-lg border bg-card p-4">
          <div className="eyebrow">Next shift</div>
          <div className="mt-2 flex items-baseline justify-between gap-3">
            <span className="text-lg font-semibold">{shiftWhen(next).day}</span>
            <span className="num text-lg">{shiftWhen(next).time}</span>
          </div>
          <div className="mt-1 text-base">{next.site.name}{next.role ? <span className="text-muted-foreground"> · {next.role}</span> : null}</div>
          <SiteLine shift={next} />
          {next.notes && <p className="mt-3 rounded-md bg-muted/50 p-2.5 text-sm">{next.notes}</p>}
          {next.status === "PENDING" ? (
            <Button asChild className="mt-4 h-12 w-full text-base"><Link href="/m/shifts">Confirm this shift</Link></Button>
          ) : postOrders.data?.pendingSiteIds.includes(next.site.id) ? (
            <Button asChild className="mt-4 h-12 w-full text-base" data-testid="read-post-orders">
              <Link href={`/m/post-orders?site=${next.site.id}`}>Read post orders to clock in</Link>
            </Button>
          ) : (
            <>
              <Button className="mt-4 h-12 w-full text-base" disabled={busy !== null || !next.canClockIn} onClick={() => clock(next, "clock-in")}>
                {busy === "clock-in" ? "Clocking in…" : "Clock in"}
              </Button>
              {!next.canClockIn && (
                <p className="mt-2 text-center text-xs text-muted-foreground">Clock-in opens 30 minutes before the start.</p>
              )}
              {next.siteHasQr && (
                <Button asChild variant="outline" className="mt-2 h-11 w-full"><Link href="/m/qr"><QrCode className="h-4 w-4" /> Scan the site&apos;s QR code instead</Link></Button>
              )}
              <LocationNotice shift={next} />
            </>
          )}
        </section>
      ) : (
        <section className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          No upcoming shifts. You&apos;ll get an SMS when a roster is published.
        </section>
      )}

      {data.pendingCount > 0 && (
        <Link href="/m/shifts" className="flex items-center justify-between rounded-lg border border-warning/40 bg-warning/10 p-3.5 text-sm">
          <span>
            <span className="num font-semibold text-warning">{data.pendingCount}</span>{" "}
            shift{data.pendingCount === 1 ? "" : "s"} waiting for your answer
          </span>
          <ChevronRight className="h-4 w-4 text-warning" />
        </Link>
      )}

      <Link href="/m/open-shifts" className="flex min-h-[52px] items-center gap-3 rounded-lg border bg-card p-3.5 text-sm" data-testid="pick-up-card">
        <CalendarPlus className="h-5 w-5 shrink-0 text-cyan" />
        <span className="flex-1">
          <span className="block font-medium">Pick up shifts</span>
          <span className="block text-muted-foreground">
            {open.data ? (open.data.shifts.length ? `${open.data.shifts.length} open shift${open.data.shifts.length === 1 ? "" : "s"} you could take` : "Nothing open for you right now") : "Checking…"}
          </span>
        </span>
        {open.data && open.data.shifts.length > 0 && <span className="num rounded bg-primary/15 px-2 py-0.5 font-semibold">{open.data.shifts.length}</span>}
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </Link>

      {(swaps.data?.incoming.length ?? 0) > 0 && (
        <Link href="/m/shifts" className="flex min-h-[52px] items-center gap-3 rounded-lg border border-primary/30 bg-primary/[0.05] p-3.5 text-sm">
          <ArrowLeftRight className="h-5 w-5 shrink-0 text-cyan" />
          <span className="flex-1"><span className="num font-semibold">{swaps.data?.incoming.length}</span> swap request{swaps.data?.incoming.length === 1 ? "" : "s"} for you</span>
          <ChevronRight className="h-4 w-4 shrink-0" />
        </Link>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Link href="/m/qr" className="col-span-2 flex min-h-[52px] items-center gap-2 rounded-lg border bg-card p-3 text-sm font-medium">
          <QrCode className="h-5 w-5 shrink-0 text-muted-foreground" /> Scan QR to clock in or out
        </Link>
        <Link href="/m/availability" className="flex min-h-[52px] items-center gap-2 rounded-lg border bg-card p-3 text-sm font-medium">
          <CalendarClock className="h-5 w-5 shrink-0 text-muted-foreground" /> Availability
        </Link>
        <Link href="/m/leave" className="flex min-h-[52px] items-center gap-2 rounded-lg border bg-card p-3 text-sm font-medium">
          <Palmtree className="h-5 w-5 shrink-0 text-muted-foreground" /> Leave
        </Link>
      </div>

      {upcoming.filter((s) => s.id !== active?.id && s.id !== next?.id && !s.clockOutAt).length > 0 && (
        <section>
          <div className="eyebrow mb-2">Coming up</div>
          <ul className="divide-y rounded-lg border bg-card">
            {upcoming.filter((s) => s.id !== active?.id && s.id !== next?.id && !s.clockOutAt).map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                <span>
                  <span className="font-medium">{shiftWhen(s).day}</span>
                  <span className="block text-muted-foreground">{s.site.name}</span>
                </span>
                <span className="num text-muted-foreground">{shiftWhen(s).time}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
