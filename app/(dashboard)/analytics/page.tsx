"use client";
import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/shell/page-header";
import { Tabs } from "@/components/ops/kit";
import { OperationalReport } from "@/components/reports/operational";
import { ProfitabilityReport } from "@/components/reports/profitability";
import { BudgetsReport } from "@/components/reports/budgets";

const TABS = [
  { key: "operations", label: "Operations" },
  { key: "profitability", label: "Profitability" },
  { key: "budgets", label: "Budgets" },
] as const;
type Tab = (typeof TABS)[number]["key"];

function Reports() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const fromUrl = params.get("tab");
  const tab: Tab = TABS.some((t) => t.key === fromUrl) ? (fromUrl as Tab) : "operations";
  const setTab = (t: Tab) => router.replace(t === "operations" ? pathname : `${pathname}?tab=${t}`, { scroll: false });
  return (
    <>
      <PageHeader title="Reports" description="Operations, profitability and budgets, drawn from live records." />
      <Tabs tabs={TABS.map((t) => ({ key: t.key, label: t.label }))} value={tab} onChange={setTab} />
      {tab === "operations" && <OperationalReport />}
      {tab === "profitability" && <ProfitabilityReport />}
      {tab === "budgets" && <BudgetsReport />}
    </>
  );
}

export default function AnalyticsPage() {
  return (
    <React.Suspense fallback={null}>
      <Reports />
    </React.Suspense>
  );
}
