"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Minus } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { Panel, Pill, type Tone } from "@/components/ops/kit";

type PlanKey = "STARTER" | "PROFESSIONAL" | "ENTERPRISE";
interface PlanRow {
  key: PlanKey; name: string; summary: string; maxEmployees: number | null; maxLocations: number | null;
  features: { key: string; label: string; included: boolean }[];
  price: { amount: number; currency: string; interval: string } | null;
}
interface Resp {
  configured: { stripe: boolean; webhook: boolean; prices: Record<PlanKey, boolean> };
  entitlements: { mode: "unmanaged" | "legacy" | "managed"; status: string; plan: PlanKey; planName: string; maxEmployees: number | null; maxLocations: number | null; readOnly: boolean; inGrace: boolean; trialDaysLeft: number | null; readOnlyAt: string | null };
  subscription: { plan: string; status: string; trialEndsAt: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; seats: number; seatsSyncedAt: string | null; linked: boolean; hasCustomer: boolean } | null;
  usage: { employees: number; locations: number };
  plans: PlanRow[];
  sms: { month: string; outbound: number; inbound: number; failed: number; segments: number }[];
}

const STATUS: Record<string, { label: string; tone: Tone }> = {
  TRIALING: { label: "Trial", tone: "blue" },
  ACTIVE: { label: "Active", tone: "green" },
  PAST_DUE: { label: "Payment overdue", tone: "red" },
  CANCELED: { label: "Cancelled", tone: "grey" },
  INCOMPLETE: { label: "Not paid yet", tone: "amber" },
  NONE: { label: "No subscription", tone: "grey" },
};

const auDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "");
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
const money = (p: NonNullable<PlanRow["price"]>) => `${new Intl.NumberFormat("en-AU", { style: "currency", currency: p.currency }).format(p.amount / 100)} per employee / ${p.interval}`;

function Meter({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const ratio = limit ? Math.min(1, used / limit) : 0;
  const over = limit !== null && used > limit;
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span>{label}</span>
        <span className={cn("num", over && "text-destructive")}>{used} <span className="text-muted-foreground">/ {limit ?? "unlimited"}</span></span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${label}: ${used} of ${limit ?? "unlimited"}`}>
        <div className={cn("h-full rounded-full", over ? "bg-destructive" : ratio > 0.85 ? "bg-warning" : "bg-primary")} style={{ width: limit ? `${ratio * 100}%` : "4%" }} />
      </div>
    </div>
  );
}

async function post(url: string, body?: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "That didn't work.");
  return json;
}

export default function BillingPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery<Resp>({ queryKey: ["billing"], queryFn: () => api(`/api/billing`), retry: false });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState<{ tone: "ok" | "err"; text: string } | null>(null);

  React.useEffect(() => {
    const p = new URLSearchParams(window.location.search).get("checkout");
    if (p === "success") setMsg({ tone: "ok", text: "Thanks. Stripe is confirming your payment; this page updates once it does." });
    if (p === "cancelled") setMsg({ tone: "err", text: "Checkout was cancelled. Nothing was charged." });
  }, []);

  async function run(key: string, fn: () => Promise<{ url?: string } | void>) {
    setBusy(key);
    setMsg(null);
    try {
      const r = await fn();
      if (r && r.url) { window.location.href = r.url; return; }
      await qc.invalidateQueries({ queryKey: ["billing"] });
      await qc.invalidateQueries({ queryKey: ["billing-status"] });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof Error ? e.message : "That didn't work." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Billing" description="Your Vigilo plan, what you're using against it, and payment." />
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="rounded-md border bg-card px-3 py-2 text-sm">{error instanceof Error && /owner/i.test(error.message) ? "Only an owner can see and change billing." : "Billing couldn't be loaded. Reload to try again."}</p>}
      {msg && <p className={cn("mb-4 rounded-md border px-3 py-2 text-sm", msg.tone === "err" ? "border-destructive/40 text-destructive" : "bg-card")}>{msg.text}</p>}
      {data && (
        <div className="space-y-4">
          {!data.configured.stripe && (
            <Panel title="Billing isn't configured">
              <p className="text-sm text-muted-foreground">
                This server has no Stripe key (STRIPE_SECRET_KEY), so there are no plan limits and nothing is charged: every feature is available, as on an unlimited trial. Self-hosted and demo installs run this way.
              </p>
            </Panel>
          )}
          <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
            <CurrentPlan data={data} busy={busy} run={run} />
            <Panel title="Usage">
              <div className="space-y-4">
                <Meter label="Active employees" used={data.usage.employees} limit={data.entitlements.maxEmployees} />
                <Meter label="Active locations" used={data.usage.locations} limit={data.entitlements.maxLocations} />
                {data.subscription?.linked && (
                  <p className="text-xs text-muted-foreground">
                    You&apos;re billed per active employee. Stripe has {data.subscription.seats} {data.subscription.seats === 1 ? "seat" : "seats"}
                    {data.subscription.seatsSyncedAt ? `, checked ${auDate(data.subscription.seatsSyncedAt)}` : ""}; it&apos;s updated daily as your team changes.
                  </p>
                )}
              </div>
            </Panel>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            {data.plans.map((p) => {
              const current = p.key === data.entitlements.plan && data.entitlements.mode === "managed";
              const canBuy = data.configured.stripe && data.configured.prices[p.key];
              const paidUp = data.subscription?.linked && data.subscription.status !== "CANCELED";
              return (
                <div key={p.key} className={cn("flex flex-col rounded-lg border bg-card p-4", current && "border-primary")}>
                  <div className="flex items-center justify-between">
                    <span className="text-cardtitle">{p.name}</span>
                    {current && <Pill tone="blue">Your plan</Pill>}
                  </div>
                  <div className="mt-0.5 text-sm text-muted-foreground">{p.price ? money(p.price) : "Set in Stripe"}</div>
                  <p className="mt-2 text-sm">{p.summary}</p>
                  <div className="num mt-3 text-xs text-muted-foreground">
                    {p.maxEmployees ?? "Unlimited"} employees · {p.maxLocations ?? "unlimited"} locations
                  </div>
                  <ul className="mt-3 flex-1 space-y-1.5 text-sm">
                    {p.features.map((f) => (
                      <li key={f.key} className={cn("flex items-start gap-2", !f.included && "text-muted-foreground")}>
                        {f.included ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" /> : <Minus className="mt-0.5 h-3.5 w-3.5 shrink-0" />} {f.label}
                      </li>
                    ))}
                  </ul>
                  <Button
                    className="mt-4 w-full" size="sm" variant={current && paidUp ? "outline" : "default"}
                    disabled={!canBuy || (current && !!paidUp) || busy !== null}
                    onClick={() => run(`plan-${p.key}`, () => post("/api/billing/checkout", { plan: p.key }))}
                  >
                    {busy === `plan-${p.key}` ? "Opening…" : current && paidUp ? "Current plan" : paidUp ? `Switch to ${p.name}` : `Choose ${p.name}`}
                  </Button>
                  {data.configured.stripe && !data.configured.prices[p.key] && <p className="mt-1.5 text-xs text-muted-foreground">No Stripe price is set for this plan yet.</p>}
                </div>
              );
            })}
          </div>

          <Panel title="SMS usage, last six months">
            {data.sms.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">No SMS sent yet.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground"><tr><th className="py-1.5">Month</th><th className="py-1.5 text-right">Sent</th><th className="py-1.5 text-right">Segments</th><th className="py-1.5 text-right">Failed</th><th className="py-1.5 text-right">Replies</th></tr></thead>
                  <tbody>
                    {data.sms.map((m) => (
                      <tr key={m.month} className="border-t"><td className="py-2">{monthLabel(m.month)}</td><td className="num py-2 text-right">{m.outbound}</td><td className="num py-2 text-right">{m.segments}</td><td className={cn("num py-2 text-right", m.failed > 0 && "text-destructive")}>{m.failed}</td><td className="num py-2 text-right">{m.inbound}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-xs text-muted-foreground">Segments estimate what your SMS provider bills: one per 153 characters. Carrier charges are on your Twilio account, not your Vigilo plan.</p>
          </Panel>
        </div>
      )}
    </>
  );
}

function CurrentPlan({ data, busy, run }: { data: Resp; busy: string | null; run: (k: string, fn: () => Promise<{ url?: string } | void>) => void }) {
  const e = data.entitlements;
  const s = data.subscription;
  const st = STATUS[e.status] ?? STATUS.NONE;
  return (
    <Panel title="Current plan">
      <div className="flex flex-wrap items-baseline gap-3">
        <span className="text-section">{e.mode === "managed" ? e.planName : e.mode === "legacy" ? "Grandfathered" : "Unlimited"}</span>
        {e.mode === "managed" && <Pill tone={st.tone}>{st.label}</Pill>}
      </div>
      <div className="mt-3 space-y-1.5 text-sm text-muted-foreground">
        {e.mode === "legacy" && <p>Your company was set up before self-serve billing. Nothing is limited; your plan is arranged with Vigilo directly.</p>}
        {e.mode === "managed" && e.status === "TRIALING" && e.trialDaysLeft !== null && (
          <p>{e.trialDaysLeft > 0 ? `${e.trialDaysLeft} ${e.trialDaysLeft === 1 ? "day" : "days"} left in your free trial` : "Your free trial has ended"}{s?.trialEndsAt ? ` (ends ${auDate(s.trialEndsAt)})` : ""}. Choose a plan below to keep going.</p>
        )}
        {e.mode === "managed" && s?.linked && s.currentPeriodEnd && (e.status === "ACTIVE" || e.status === "TRIALING") && (
          <p>{s.cancelAtPeriodEnd ? `Cancels on ${auDate(s.currentPeriodEnd)}. You keep full access until then.` : `Renews on ${auDate(s.currentPeriodEnd)}.`}</p>
        )}
        {e.mode === "managed" && s && !s.linked && e.status === "ACTIVE" && <p>Your plan is arranged with Vigilo directly; there&apos;s no card on file.</p>}
        {e.inGrace && e.readOnlyAt && <p className="text-destructive">Payment is needed. The console becomes read-only on {auDate(e.readOnlyAt)}.</p>}
        {e.readOnly && <p className="text-destructive">The console is read-only until payment is sorted out. Your data, timesheets and payroll exports are still available.</p>}
      </div>
      {data.configured.stripe && s?.hasCustomer && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => run("portal", () => post("/api/billing/portal"))}>
            {busy === "portal" ? "Opening…" : "Invoices and payment method"}
          </Button>
          {s.linked && e.status !== "CANCELED" && (
            s.cancelAtPeriodEnd ? (
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => run("resume", () => post("/api/billing/cancel", { cancel: false }))}>Keep my subscription</Button>
            ) : (
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => { if (window.confirm("Cancel at the end of the current period? You keep full access until then.")) run("cancel", () => post("/api/billing/cancel", { cancel: true })); }}>Cancel subscription</Button>
            )
          )}
        </div>
      )}
      {data.configured.stripe && !data.configured.webhook && <p className="mt-3 text-xs text-muted-foreground">STRIPE_WEBHOOK_SECRET isn&apos;t set, so payments made in Stripe won&apos;t show here.</p>}
    </Panel>
  );
}
