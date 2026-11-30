"use client";
// Console banners for self-serve companies: subscription state (trial
// ending, payment overdue, read-only) and the setup checklist until it's
// finished or dismissed (self-serve sign-ups only). Billing banners only
// appear when Stripe billing manages the company.
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";

interface Status { mode: string; status: string; plan: string; readOnly: boolean; inGrace: boolean; trialDaysLeft: number | null; readOnlyAt: string | null; isOwner: boolean }
interface Welcome { done: number; total: number; dismissed: boolean; banner: boolean; canEdit?: boolean }

const auDate = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short" });

export function AccountBanners() {
  const pathname = usePathname();
  const qc = useQueryClient();
  const status = useQuery<Status>({ queryKey: ["billing-status"], queryFn: () => api(`/api/billing/status`), staleTime: 60_000 });
  const welcome = useQuery<Welcome>({ queryKey: ["welcome"], queryFn: () => api(`/api/welcome`), staleTime: 60_000 });
  const s = status.data;
  const w = welcome.data;

  let billing: { tone: "warn" | "crit" | "info"; text: string } | null = null;
  if (s?.mode === "managed") {
    const pay = s.isOwner ? "Choose a plan in Billing" : "Ask an owner to choose a plan in Billing";
    if (s.readOnly) billing = { tone: "crit", text: `Your subscription has lapsed, so the console is read-only: you can view everything and export payroll, but not make changes. ${s.isOwner ? "Pay in Billing to restore full access." : "Ask an owner to pay in Billing."}` };
    else if (s.inGrace && s.readOnlyAt) billing = { tone: "warn", text: `${s.status === "PAST_DUE" ? "A payment failed" : "Your free trial has ended"}. ${pay} before ${auDate(s.readOnlyAt)} to avoid read-only mode.` };
    else if (s.status === "TRIALING" && s.trialDaysLeft !== null && s.trialDaysLeft <= 5) billing = { tone: "info", text: `${s.trialDaysLeft} ${s.trialDaysLeft === 1 ? "day" : "days"} left in your free trial. ${pay} to keep going.` };
  }
  const showSetup = Boolean(w?.banner) && pathname !== "/welcome";

  async function dismiss() {
    const next = await api<Welcome>(`/api/welcome`, { method: "POST", body: JSON.stringify({ dismissed: true }) }).catch(() => null);
    if (next) qc.setQueryData(["welcome"], (old: Welcome | undefined) => ({ ...old, ...next }));
  }

  if (!billing && !showSetup) return null;
  return (
    <div className="mb-4 space-y-2" data-testid="account-banners">
      {billing && (
        <div role="status" data-banner="billing" className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-[13px]", billing.tone === "crit" ? "border-destructive/50 bg-destructive/5" : billing.tone === "warn" ? "border-warning/50 bg-warning/5" : "bg-card")}>
          <span className="min-w-0 flex-1">{billing.text}</span>
          {pathname !== "/billing" && <Link href="/billing" className="font-medium text-cyan hover:underline">Billing</Link>}
        </div>
      )}
      {showSetup && (
        <div data-banner="setup" className="flex items-center gap-3 rounded-md border bg-card px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1">Finish setting up your company: {w!.done} of {w!.total} steps done.</span>
          <Link href="/welcome" className="font-medium text-cyan hover:underline">Continue setup</Link>
          {w!.canEdit && (
            <button type="button" onClick={dismiss} className="rounded p-1 text-muted-foreground hover:bg-accent" aria-label="Hide the setup banner">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
