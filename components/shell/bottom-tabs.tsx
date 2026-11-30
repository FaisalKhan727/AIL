"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { CalendarDays, ClipboardList, LayoutDashboard, LogOut, MoreHorizontal, Users, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { navFor } from "@/components/shell/nav";
import { useShellStatus } from "@/components/shell/sidebar";

const PRIMARY = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/rosters", label: "Schedule", icon: CalendarDays },
  { href: "/timesheets", label: "Timesheets", icon: ClipboardList },
  { href: "/guards", label: "Employees", icon: Users },
] as const;

export function BottomTabs() {
  const { modules } = useShellStatus();
  const MORE = navFor(modules).map((g) => ({ section: g.section, items: g.items.filter((i) => !PRIMARY.some((p) => p.href === i.href)) })).filter((g) => g.items.length);
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = React.useState(false);

  React.useEffect(() => { setMoreOpen(false); }, [pathname]);

  function isActive(href: string) {
    return pathname === href || pathname.startsWith(href + "/");
  }
  const moreActive = MORE.some((g) => g.items.some((m) => isActive(m.href)));

  return (
    <>
      {moreOpen && (
        <div
          className="fixed inset-0 z-50 bg-[rgb(16_24_40/0.36)] md:hidden"
          onClick={() => setMoreOpen(false)}
          aria-hidden
        />
      )}
      {moreOpen && (
        <div
          role="dialog"
          aria-label="More menu"
          className="fixed inset-x-0 bottom-0 z-50 md:hidden bg-popover border-t rounded-t-lg pb-safe"
        >
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <span className="text-[15px] font-semibold">Menu</span>
            <button
              onClick={() => setMoreOpen(false)}
              className="rounded-md p-2 hover:bg-muted"
              aria-label="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <nav className="max-h-[70vh] overflow-y-auto px-2 pb-2">
            {MORE.map((g) => (
              <div key={g.section} className="mb-1">
                <div className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">{g.section}</div>
                <div className="grid grid-cols-2 gap-1">
                  {g.items.map((item) => {
                    const Icon = item.icon;
                    const active = isActive(item.href);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        className={cn("flex h-11 items-center gap-2.5 rounded-md px-3 text-[14px]", active ? "bg-primary/[0.08] font-medium text-primary" : "text-foreground hover:bg-muted")}
                      >
                        <Icon className="h-4 w-4" strokeWidth={1.75} />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
            <button
              onClick={() => signOut({ callbackUrl: "/login" })}
              className="mt-1 flex h-11 w-full items-center gap-2.5 rounded-md px-3 text-[14px] text-destructive hover:bg-destructive/[0.07]"
            >
              <LogOut className="h-4 w-4" strokeWidth={1.75} />
              Sign out
            </button>
          </nav>
        </div>
      )}

      <nav
        className="fixed inset-x-0 bottom-0 z-40 md:hidden bg-card border-t pb-safe"
        aria-label="Primary"
      >
        <ul className="grid grid-cols-5 h-16">
          {PRIMARY.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.href);
            return (
              <li key={item.href} className="contents">
                <Link
                  href={item.href}
                  className={cn(
                    "flex flex-col items-center justify-center gap-0.5 text-[11px] tracking-tight",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  <Icon className={cn("h-5 w-5", active && "text-primary")} strokeWidth={1.75} />
                  <span className={cn(active && "font-medium")}>{item.label}</span>
                </Link>
              </li>
            );
          })}
          <li className="contents">
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              className={cn(
                "flex flex-col items-center justify-center gap-0.5 text-[11px] tracking-tight",
                moreActive ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <MoreHorizontal className={cn("h-5 w-5", moreActive && "text-primary")} strokeWidth={1.75} />
              <span className={cn(moreActive && "font-medium")}>Menu</span>
            </button>
          </li>
        </ul>
      </nav>
    </>
  );
}
