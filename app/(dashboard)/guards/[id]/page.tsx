"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ChevronLeft, Pencil, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { StatusPill } from "@/components/ops/kit";
import { GuardFormDialog } from "@/components/guards/guard-form-dialog";
import { DevicesCard } from "@/components/messaging/devices-card";
import { ComplianceBadge, OverviewTab } from "@/components/guards/record/overview-tab";
import { LicencesTab } from "@/components/guards/record/licences-tab";
import { ScheduleTab, TimesheetsTab, TrainingTab } from "@/components/guards/record/summary-tabs";
import { ActivityTab, AvailabilityTab } from "@/components/guards/record/availability-activity";
import { HrTab } from "@/components/guards/record/hr-tab";
import { DocumentsTab } from "@/components/guards/record/documents-tab";
import { RestrictedNote, EMPLOYMENT_LABEL } from "@/components/guards/record/shared";
import type { GuardDetail, RecordData } from "@/components/guards/record/types";
import { api } from "@/lib/fetcher";
import { formatPhoneAU, cn } from "@/lib/utils";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "licences", label: "Licences" },
  { key: "training", label: "Training" },
  { key: "availability", label: "Availability & leave" },
  { key: "schedule", label: "Schedule" },
  { key: "timesheets", label: "Timesheets & pay" },
  { key: "hr", label: "HR", hr: true },
  { key: "documents", label: "Documents", hr: true },
  { key: "devices", label: "Devices" },
  { key: "activity", label: "Activity" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export default function GuardDetailPage() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const qc = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const [editOpen, setEditOpen] = React.useState(false);
  const initialTab = (TABS.find((t) => t.key === search.get("tab"))?.key ?? "overview") as TabKey;
  const [tab, setTabState] = React.useState<TabKey>(initialTab);
  const setTab = React.useCallback((t: string) => {
    const k = (TABS.find((x) => x.key === t)?.key ?? "overview") as TabKey;
    setTabState(k);
    const u = new URL(window.location.href);
    if (k === "overview") u.searchParams.delete("tab"); else u.searchParams.set("tab", k);
    window.history.replaceState(null, "", u.pathname + u.search);
  }, []);

  const { data, isLoading, isError, refetch } = useQuery<GuardDetail>({ queryKey: ["guard", id], queryFn: () => api(`/api/guards/${id}`) });
  const rec = useQuery<RecordData>({ queryKey: ["guard-record", id], queryFn: () => api(`/api/guards/${id}/record`) });
  const hrAccess = rec.data?.hrAccess;

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["guard", id] });
    qc.invalidateQueries({ queryKey: ["guard-record", id] });
    qc.invalidateQueries({ queryKey: ["licences"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["guards"] });
    qc.invalidateQueries({ queryKey: ["hr-employees"] });
  };

  async function remove() {
    if (!data) return;
    if (!confirm("Delete this employee? People with shift history are kept as inactive instead of fully removed, and their offboarding checklist starts.")) return;
    try {
      const r = await api<{ hardDeleted: boolean; shiftCount?: number }>(`/api/guards/${id}`, { method: "DELETE" });
      toast({ title: r.hardDeleted ? "Employee deleted" : `Employee deactivated (${r.shiftCount ?? 0} shifts in history)`, variant: "success" });
      qc.invalidateQueries({ queryKey: ["guards"] });
      qc.invalidateQueries({ queryKey: ["hr-employees"] });
      if (r.hardDeleted) router.push("/guards");
      else refreshAll();
    } catch (e: unknown) {
      toast({ title: "Delete failed", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  if (isLoading) return <Skeleton rows={8} />;
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (!data) return <div className="text-muted-foreground">Not found.</div>;
  const name = `${data.firstName} ${data.lastName}`;
  const visibleTabs = TABS.filter((t) => !("hr" in t) || hrAccess !== false);

  return (
    <>
      <Link href="/guards" className="mb-2 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ChevronLeft className="h-4 w-4" /> Employees</Link>
      <PageHeader
        title={name}
        description={`${formatPhoneAU(data.phone)}${data.email ? ` · ${data.email}` : ""} · ${EMPLOYMENT_LABEL[data.employmentType] ?? data.employmentType}`}
        actions={
          <>
            <Button variant="outline" onClick={() => setEditOpen(true)}><Pencil className="h-4 w-4" /> Edit</Button>
            <Button variant="destructive" onClick={remove}><Trash2 className="h-4 w-4" /> Delete</Button>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <StatusPill status={data.active ? "ACTIVE" : "INACTIVE"} />
        {rec.data && <ComplianceBadge level={rec.data.compliance.level} />}
      </div>

      <div className="-mx-4 mb-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <div className="flex min-w-max items-center gap-x-1 border-b" role="tablist" aria-label="Employee record">
          {visibleTabs.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={cn(
                "-mb-px flex h-9 items-center whitespace-nowrap border-b-2 px-2.5 text-[13px] transition-colors duration-150",
                tab === t.key ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div role="tabpanel">
        {tab === "overview" && <OverviewTab g={data} rec={rec.data} onTab={setTab} />}
        {tab === "licences" && <LicencesTab guardId={id} guardName={name} onChanged={refreshAll} />}
        {tab === "training" && <TrainingTab rec={rec.data} />}
        {tab === "availability" && <AvailabilityTab g={data} rec={rec.data} />}
        {tab === "schedule" && <ScheduleTab g={data} rec={rec.data} />}
        {tab === "timesheets" && <TimesheetsTab g={data} rec={rec.data} />}
        {tab === "hr" && (hrAccess === false ? <RestrictedNote /> : hrAccess ? <HrTab guardId={id} /> : <Skeleton rows={6} />)}
        {tab === "documents" && (hrAccess === false ? <RestrictedNote /> : hrAccess ? <DocumentsTab guardId={id} /> : <Skeleton rows={4} />)}
        {tab === "devices" && <DevicesCard guardId={id} />}
        {tab === "activity" && <ActivityTab g={data} />}
      </div>

      <GuardFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        initial={{
          id: data.id,
          firstName: data.firstName,
          lastName: data.lastName,
          phone: data.phone,
          email: data.email ?? undefined,
          licenceNumber: data.licenceNumber ?? undefined,
          licenceExpiry: data.licenceExpiry ? new Date(data.licenceExpiry).toISOString().slice(0, 10) : undefined,
          payRate: data.payRate ? String(data.payRate) : undefined,
          employmentType: data.employmentType,
          permanentNight: data.permanentNight,
          isSupervisor: data.isSupervisor,
          allowances: data.allowances ?? [],
          payrollRef: data.payrollRef ?? undefined,
          notes: data.notes ?? undefined,
          active: data.active,
        }}
        onSaved={refreshAll}
      />
    </>
  );
}
