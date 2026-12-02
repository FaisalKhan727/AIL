"use client";
// Frame of the client portal (/client): a header with the client's name and a
// scrollable section bar that works on a phone.
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { useQuery } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { VigiloMark } from "@/components/shell/logo";
import { CompanyLogo } from "@/components/saas/company-logo";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { PORTAL_SECTIONS, sectionForPath, type PortalSection } from "@/lib/client-timesheets";

export interface ClientMe { name: string; client: string; company: string; tz: string; showNames: boolean; sites: { id: string; name: string; address: string }[]; features?: { activityLog: boolean; visitorLog: boolean }; sections?: string[] }

export function useClientMe() {
  return useQuery<ClientMe>({ queryKey: ["client-me"], queryFn: () => api(`/api/client/me`), staleTime: 60_000 });
}

// Each section can be hidden by the company (Settings → Client portal);
// Overview and Security are always there.
const NAV: { href: string; label: string; section?: PortalSection }[] = [
  { href: "/client", label: "Overview" },
  ...PORTAL_SECTIONS.map((s) => ({ href: s.href, label: s.label, section: s.key })),
  { href: "/client/security", label: "Security" },
];

export function ClientShell({ children }: { children: React.ReactNode }) {
  const { data: me } = useClientMe();
  const path = usePathname();
  const section = sectionForPath(path);
  const hidden = Boolean(me?.sections && section && !me.sections.includes(section));
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-30 border-b bg-card">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
          <VigiloMark className="h-5 w-5 shrink-0" />
          <CompanyLogo src="/api/branding/logo" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[14px] font-semibold">{me?.client ?? "Client portal"}</div>
            <div className="truncate text-[12px] text-muted-foreground">{me ? `Security services by ${me.company}` : ""}</div>
          </div>
          <span className="hidden text-[13px] text-muted-foreground sm:inline">{me?.name}</span>
          <Button variant="ghost" size="sm" onClick={() => signOut({ callbackUrl: "/login" })}><LogOut /> <span className="hidden sm:inline">Sign out</span></Button>
        </div>
        <nav aria-label="Client portal" className="mx-auto max-w-6xl overflow-x-auto px-2">
          <div className="flex w-max gap-x-1">
            {NAV.filter((n) => !n.section || me?.sections?.includes(n.section)).map((n) => {
              const active = n.href === "/client" ? path === "/client" : path?.startsWith(n.href);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  aria-current={active ? "page" : undefined}
                  className={cn("-mb-px flex h-10 items-center whitespace-nowrap border-b-2 px-2.5 text-[13px] transition-colors duration-150", active ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
                >
                  {n.label}
                </Link>
              );
            })}
          </div>
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-5">{hidden ? <Empty>This section isn&apos;t part of your portal. Choose another section above.</Empty> : children}</main>
    </div>
  );
}

export function PortalHeading({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-title">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-[14px] text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/** Times are always shown in the security company's timezone. */
export function useFormat() {
  const { data: me } = useClientMe();
  const timeZone = me?.tz || "Australia/Melbourne";
  return React.useMemo(() => ({
    time: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }) : "—"),
    day: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone }) : "—"),
    date: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-AU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone }) : "—"),
    dateTime: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone }) : "—"),
    /** A date-only "yyyy-MM-dd" as "Mon 3 Dec" with no timezone shift. */
    ymd: (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }),
    timeZone,
  }), [timeZone]);
}

export function StatGrid({ children }: { children: React.ReactNode }) {
  return <div className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-4">{children}</div>;
}

export const hrs = (n: number) => `${n.toFixed(n % 1 === 0 ? 0 : 1)} h`;

/** "yyyy-MM-dd" for today offset by n days in the given zone. */
export function localDay(tz: string, offsetDays = 0): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 86_400_000));
  return parts;
}

export function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-2 text-[13px]">
      <label className="space-y-1"><span className="block text-[12px] text-muted-foreground">From</span><input type="date" className="h-9 rounded-md border bg-background px-2" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to)} /></label>
      <label className="space-y-1"><span className="block text-[12px] text-muted-foreground">To</span><input type="date" className="h-9 rounded-md border bg-background px-2" value={to} min={from} onChange={(e) => e.target.value && onChange(from, e.target.value)} /></label>
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border bg-card px-4 py-8 text-center text-[13px] text-muted-foreground">{children}</p>;
}
