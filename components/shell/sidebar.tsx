"use client";
// Application shell: grouped, collapsible sidebar (224px / 64px), top bar with
// global search, theme switch and account menu, plus the mobile app bar.
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronsLeft, ChevronsRight, Keyboard, LogOut, Monitor, Moon, Search, Sun } from "lucide-react";
import { cn } from "@/lib/utils";
import { api } from "@/lib/fetcher";
import { VigiloMark, VigiloWordmark } from "@/components/shell/logo";
import { CompanyLogo } from "@/components/saas/company-logo";
import { isActive, navFor, type BadgeKey } from "@/components/shell/nav";
import { useShell, type ThemeChoice } from "@/components/shell/shell-context";

/** Counts for the sidebar badges; shares its cache with the dashboard. */
export function useShellStatus() {
  const dash = useQuery<{ kpis: { complianceAlerts?: number; activeAlarms?: number; openIncidents?: number; activePatrols?: number; timesheetsToApprove?: number; requestsPending?: number } }>({
    queryKey: ["dashboard"],
    queryFn: () => api(`/api/dashboard`),
    staleTime: 30_000,
  });
  const settings = useQuery<{ sms: { configured: boolean }; settings?: Record<string, string> }>({
    queryKey: ["settings"],
    queryFn: () => api(`/api/settings`),
    staleTime: 300_000,
  });
  const messages = useQuery<{ unread: number }>({
    queryKey: ["msg-unread"],
    queryFn: () => api(`/api/messaging/unread`),
    refetchInterval: 30_000,
  });
  return {
    badges: {
      compliance: dash.data?.kpis.complianceAlerts ?? 0,
      alarms: dash.data?.kpis.activeAlarms ?? 0,
      incidents: dash.data?.kpis.openIncidents ?? 0,
      patrols: dash.data?.kpis.activePatrols ?? 0,
      timesheets: dash.data?.kpis.timesheetsToApprove ?? 0,
      requests: dash.data?.kpis.requestsPending ?? 0,
      messages: messages.data?.unread ?? 0,
    } as Record<BadgeKey, number>,
    smsLive: settings.data?.sms.configured,
    modules: { security: settings.data?.settings?.module_security !== "false" },
  };
}

export function Sidebar({ companyName, logoUrl }: { companyName: string; logoUrl?: string | null }) {
  const pathname = usePathname();
  const { collapsed, toggleSidebar } = useShell();
  const { badges, modules } = useShellStatus();

  return (
    <aside
      className={cn(
        "fixed inset-y-0 left-0 z-40 hidden flex-col border-r bg-[hsl(var(--sidebar))] transition-[width] duration-150 md:flex",
        collapsed ? "w-16" : "w-56",
      )}
      aria-label="Main navigation"
    >
      <div className={cn("flex h-14 shrink-0 items-center border-b", collapsed ? "justify-center px-0" : "gap-2 px-4")}>
        <Link href="/dashboard" className="flex min-w-0 items-center gap-2" aria-label="Vigilo overview">
          <VigiloMark className="h-5 w-5 shrink-0" />
          {!collapsed && (
            <span className="min-w-0">
              <VigiloWordmark className="block text-[15px] leading-5" />
              <span className="block truncate text-[11px] leading-4 text-muted-foreground" title={companyName}>{companyName}</span>
            </span>
          )}
          {!collapsed && logoUrl && <CompanyLogo src={logoUrl} className="ml-auto" />}
        </Link>
      </div>
      <nav className="flex-1 overflow-y-auto overflow-x-hidden py-2">
        {navFor(modules).map((group) => (
          <div key={group.section} className="mb-2">
            {collapsed ? <div className="mx-4 my-2 border-t first:hidden" /> : <div className="px-4 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">{group.section}</div>}
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isActive(pathname, item.href);
              const badge = item.badge ? badges[item.badge] : 0;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  aria-label={collapsed ? item.label : undefined}
                  className={cn(
                    "group relative mx-2 flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors duration-100",
                    collapsed && "justify-center px-0",
                    active ? "bg-primary/[0.08] font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                  {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
                  {badge > 0 && (
                    <span
                      className={cn(
                        "num rounded px-1 text-[11px] leading-4",
                        item.badge === "alarms" ? "bg-destructive text-white" : "bg-muted text-foreground",
                        collapsed && "absolute right-1 top-0.5 px-0.5 text-[10px]",
                      )}
                    >
                      {badge}
                    </span>
                  )}
                  {collapsed && <Tooltip>{item.label}</Tooltip>}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="border-t p-2">
        <button
          onClick={toggleSidebar}
          className={cn("group relative flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground", collapsed && "justify-center px-0")}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRight className="h-4 w-4" strokeWidth={1.75} /> : <ChevronsLeft className="h-4 w-4" strokeWidth={1.75} />}
          {!collapsed && <span className="flex-1 text-left">Collapse</span>}
          {!collapsed && <kbd className="kbd">[</kbd>}
          {collapsed && <Tooltip>Expand sidebar  [</Tooltip>}
        </button>
      </div>
    </aside>
  );
}

function Tooltip({ children }: { children: React.ReactNode }) {
  return (
    <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[12px] font-medium text-background opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-focus-visible:opacity-100">
      {children}
    </span>
  );
}

export function TopBar() {
  const { data: session } = useSession();
  const { smsLive } = useShellStatus();
  const { collapsed, openPalette, openShortcuts } = useShell();
  const user = session?.user;
  const initials = (user?.name || "?").split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const [menu, setMenu] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  return (
    <header className={cn("sticky top-0 z-30 hidden h-14 items-center gap-3 border-b bg-card px-6 transition-[padding] duration-150 md:flex")}>
      <button
        onClick={openPalette}
        className="flex h-8 w-full max-w-md min-w-0 items-center gap-2 rounded-md border bg-background px-2.5 text-[13px] text-muted-foreground transition-colors hover:border-input"
      >
        <Search className="h-4 w-4" strokeWidth={1.75} />
        <span className="flex-1 truncate text-left">Search employees, locations, pages…</span>
        <kbd className="kbd">⌘K</kbd>
      </button>
      <div className="ml-auto flex items-center gap-1">
        {smsLive === false && (
          <Link href="/settings" className="mr-2 flex items-center gap-1.5 text-[12px] text-muted-foreground hover:text-foreground" title="Twilio credentials are missing, so texts are only logged">
            <span className="dot text-warning" /><span className="hidden whitespace-nowrap xl:inline">SMS not connected</span>
          </Link>
        )}
        <ThemeButton />
        <button onClick={openShortcuts} className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
          <Keyboard className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <div className="relative ml-1" ref={ref}>
          <button onClick={() => setMenu((m) => !m)} className="flex h-8 items-center gap-2 rounded-md pl-1 pr-2 hover:bg-muted" aria-haspopup="menu" aria-expanded={menu}>
            <span className="grid h-6 w-6 place-items-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">{initials}</span>
            <span className="hidden whitespace-nowrap text-left text-[13px] font-medium leading-tight lg:inline">{user?.name}</span>
          </button>
          {menu && (
            <div role="menu" className="absolute right-0 top-9 z-50 w-56 rounded-lg border bg-popover p-1 shadow-[0_8px_24px_-8px_rgb(16_24_40/0.18)]">
              <div className="px-2 py-1.5">
                <div className="truncate text-[13px] font-medium">{user?.name}</div>
                <div className="truncate text-[12px] text-muted-foreground">{user?.email} · {user?.role === "OWNER" ? "Owner" : "Manager"}</div>
              </div>
              <div className="my-1 border-t" />
              <Link role="menuitem" href="/settings" className="flex h-8 items-center rounded-md px-2 text-[13px] hover:bg-muted" onClick={() => setMenu(false)}>Settings</Link>
              <Link role="menuitem" href="/help" className="flex h-8 items-center rounded-md px-2 text-[13px] hover:bg-muted" onClick={() => setMenu(false)}>Help and support</Link>
              <a role="menuitem" href="/m" target="_blank" className="flex h-8 items-center rounded-md px-2 text-[13px] hover:bg-muted">Open employee app ↗</a>
              <div className="my-1 border-t" />
              <button role="menuitem" onClick={() => signOut({ callbackUrl: "/login" })} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-destructive hover:bg-destructive/[0.07]">
                <LogOut className="h-4 w-4" strokeWidth={1.75} /> Sign out
              </button>
            </div>
          )}
        </div>
      </div>
      {/* keeps the header aligned with the sidebar width */}
      <span className="sr-only">{collapsed ? "Sidebar collapsed" : "Sidebar expanded"}</span>
    </header>
  );
}

function ThemeButton() {
  const { theme, setTheme } = useShell();
  const next: Record<ThemeChoice, ThemeChoice> = { light: "dark", dark: "system", system: "light" };
  const Icon = theme === "dark" ? Moon : theme === "system" ? Monitor : Sun;
  const label = `Theme: ${theme}. Switch to ${next[theme]}`;
  return (
    <button onClick={() => setTheme(next[theme])} className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={label} title={label}>
      <Icon className="h-4 w-4" strokeWidth={1.75} />
    </button>
  );
}

/** Mobile: compact app bar; navigation lives in the bottom tab bar. */
export function MobileBar({ companyName, logoUrl }: { companyName: string; logoUrl?: string | null }) {
  const { openPalette } = useShell();
  return (
    <header className="sticky top-0 z-30 border-b bg-card pt-safe md:hidden">
      <div className="flex h-12 items-center justify-between px-4">
        <div className="flex min-w-0 items-center gap-2">
          <VigiloMark className="h-5 w-5 shrink-0" />
          {logoUrl && <CompanyLogo src={logoUrl} />}
          <span className="truncate text-[14px] font-semibold">{companyName}</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={openPalette} aria-label="Search" className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><Search className="h-5 w-5" strokeWidth={1.75} /></button>
          <ThemeButton />
        </div>
      </div>
    </header>
  );
}
