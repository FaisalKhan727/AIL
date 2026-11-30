"use client";
import * as React from "react";
import Link from "next/link";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, Search, Settings2, Trash2, Upload } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Pill } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { formatPhoneAU } from "@/lib/utils";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { GuardFormDialog } from "@/components/guards/guard-form-dialog";
import { ImportGuardsDialog } from "@/components/guards/import-guards-dialog";
import { ComplianceBadge } from "@/components/guards/record/overview-tab";
import { EMPLOYMENT_LABEL, auDay } from "@/components/guards/record/shared";
import { useToast } from "@/components/ui/toast";

interface Row {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  active: boolean;
  employmentType: string;
  payRate: string | null;
  licenceNumber: string | null;
  licenceExpiry: string | null;
  compliance: { level: "ok" | "warn" | "block"; issues: string[] };
  positionTitle?: string | null;
  documentsExpiring?: number;
  onboarding?: { done: number; total: number; overdue: number; complete: boolean } | null;
}
interface Resp { hrAccess: boolean; counts: { total: number; block: number; warn: number }; rows: Row[]; nextOffset: number | null }

const PAGE = 200;

function ExpiryCell({ iso }: { iso: string | null }) {
  if (!iso) return <span className="text-muted-foreground">—</span>;
  const days = Math.floor((new Date(`${iso}T00:00:00Z`).getTime() - Date.now()) / 86_400_000);
  if (days < 0) return <Pill tone="red">Expired {auDay(iso)}</Pill>;
  if (days <= 30) return <Pill tone="amber">{auDay(iso)} · {days}d</Pill>;
  return <span className="num text-[13px] text-muted-foreground">{auDay(iso)}</span>;
}

function Onboarding({ o }: { o: Row["onboarding"] }) {
  if (o === undefined) return null;
  if (!o) return <span className="text-muted-foreground">—</span>;
  if (o.complete) return <Pill tone="green">Done</Pill>;
  return <Pill tone={o.overdue ? "red" : "amber"}>{o.done}/{o.total}{o.overdue ? ` · ${o.overdue} overdue` : ""}</Pill>;
}

export default function GuardsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = React.useState("");
  const [active, setActive] = React.useState<"all" | "true" | "false">("true");
  const [type, setType] = React.useState("");
  const [compliance, setCompliance] = React.useState("");
  const [documents, setDocuments] = React.useState("");
  const [onboarding, setOnboarding] = React.useState("");
  const [sort, setSort] = React.useState("name");
  const [openNew, setOpenNew] = React.useState(false);
  const [openImport, setOpenImport] = React.useState(false);
  // Deep links: /guards?new=1, /guards?import=1 (command palette) and the
  // dashboard's /guards?documents=expiring, /guards?onboarding=incomplete.
  React.useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("new")) setOpenNew(true);
    if (p.get("import")) setOpenImport(true);
    if (p.get("documents") === "expiring") setDocuments("expiring");
    if (p.get("onboarding") === "incomplete") setOnboarding("incomplete");
    if (p.get("compliance")) setCompliance(p.get("compliance")!);
    if ([...p.keys()].length) window.history.replaceState(null, "", "/guards");
  }, []);

  const debouncedQ = useDebouncedValue(q, 300);
  const params = React.useMemo(() => {
    const p = new URLSearchParams({ active, sort });
    if (debouncedQ) p.set("q", debouncedQ);
    if (type) p.set("type", type);
    if (compliance) p.set("compliance", compliance);
    if (documents) p.set("documents", documents);
    if (onboarding) p.set("onboarding", onboarding);
    return p;
  }, [debouncedQ, active, sort, type, compliance, documents, onboarding]);

  const { data, isLoading, isFetching, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ["hr-employees", params.toString()],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Resp>(`/api/hr/employees?${params.toString()}&offset=${pageParam}&limit=${PAGE}`),
    getNextPageParam: (last) => last.nextOffset ?? undefined,
  });
  const rows = React.useMemo(() => data?.pages.flatMap((p) => p.rows) ?? [], [data]);
  const first = data?.pages[0];
  const hr = first?.hrAccess ?? false;
  const total = first?.counts.total ?? 0;

  const refresh = () => { qc.invalidateQueries({ queryKey: ["hr-employees"] }); qc.invalidateQueries({ queryKey: ["guards"] }); };

  async function deleteGuard(g: Row) {
    if (!confirm(`Delete ${g.firstName} ${g.lastName}? People with shift history are kept as inactive instead of fully removed.`)) return;
    try {
      const r = await api<{ hardDeleted: boolean; shiftCount?: number }>(`/api/guards/${g.id}`, { method: "DELETE" });
      toast({ title: r.hardDeleted ? "Employee deleted" : `Employee deactivated (${r.shiftCount ?? 0} shifts in history)`, variant: "success" });
      refresh();
      qc.invalidateQueries({ queryKey: ["guard", g.id] });
    } catch (e: unknown) {
      toast({ title: "Delete failed", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  const filtered = Boolean(type || compliance || documents || onboarding);
  const selectCls = "h-10 md:h-9 w-full sm:w-auto";

  return (
    <>
      <PageHeader
        title="Employees"
        description={`${total.toLocaleString("en-AU")} ${total === 1 ? "employee" : "employees"}${first && (first.counts.block || first.counts.warn) ? ` · ${first.counts.block} not cleared, ${first.counts.warn} need attention` : ""}. Open someone for their licences, training, HR file and history.`}
        actions={
          <>
            {hr && <Button variant="outline" asChild><Link href="/guards/hr-settings"><Settings2 className="h-4 w-4" /> HR settings</Link></Button>}
            <Button variant="outline" asChild><a href={`/api/hr/employees?${params.toString()}&format=csv`}><Download className="h-4 w-4" /> Export</a></Button>
            <Button variant="outline" onClick={() => setOpenImport(true)}><Upload className="h-4 w-4" /> Bulk import</Button>
            <Button onClick={() => setOpenNew(true)}><Plus className="h-4 w-4" /> Add employee</Button>
          </>
        }
      />

      <div className="mb-4 space-y-2">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8 pr-24" placeholder="Search name, phone, email, licence, payroll ref" value={q} onChange={(e) => setQ(e.target.value)} />
          {isFetching && <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">Searching…</span>}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <Select aria-label="Status" className={selectCls} value={active} onChange={(e) => setActive(e.target.value as typeof active)}>
            <option value="true">Active</option><option value="false">Inactive</option><option value="all">All</option>
          </Select>
          <Select aria-label="Employment type" className={selectCls} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Any employment type</option><option value="FULL_TIME">Full-time</option><option value="PART_TIME">Part-time</option><option value="CASUAL">Casual</option>
          </Select>
          <Select aria-label="Compliance" className={selectCls} value={compliance} onChange={(e) => setCompliance(e.target.value)}>
            <option value="">Any compliance</option><option value="block">Not cleared</option><option value="warn">Needs attention</option><option value="ok">Cleared</option>
          </Select>
          {hr && (
            <Select aria-label="Documents" className={selectCls} value={documents} onChange={(e) => setDocuments(e.target.value)}>
              <option value="">Any documents</option><option value="expiring">Documents or visa expiring</option>
            </Select>
          )}
          {hr && (
            <Select aria-label="Onboarding" className={selectCls} value={onboarding} onChange={(e) => setOnboarding(e.target.value)}>
              <option value="">Any onboarding</option><option value="incomplete">Onboarding incomplete</option>
            </Select>
          )}
          <Select aria-label="Sort" className={selectCls} value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name">Sort by name</option><option value="expiry">Licence expiry, soonest</option>
          </Select>
          {filtered && <Button variant="ghost" onClick={() => { setType(""); setCompliance(""); setDocuments(""); setOnboarding(""); }}>Clear filters</Button>}
        </div>
      </div>

      {/* Mobile: card list */}
      <div className="space-y-2 md:hidden">
        {isLoading && <Card><CardContent className="py-8 text-center text-muted-foreground">Loading…</CardContent></Card>}
        {!isLoading && rows.length === 0 && <Card><CardContent className="py-8 text-center text-muted-foreground">{filtered || q ? "No one matches." : "No employees yet. Add them one at a time or bulk import a spreadsheet."}</CardContent></Card>}
        {rows.map((g) => (
          <Card key={g.id}>
            <CardContent className="flex items-start gap-3 p-3">
              <Link href={`/guards/${g.id}`} className="min-w-0 flex-1 active:opacity-70">
                <div className="truncate text-base font-semibold">{g.firstName} {g.lastName}</div>
                <div className="truncate font-mono text-sm text-muted-foreground">{formatPhoneAU(g.phone)}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                  {!g.active && <Pill tone="grey">Inactive</Pill>}
                  <ComplianceBadge level={g.compliance.level} />
                  <span className="text-muted-foreground">{EMPLOYMENT_LABEL[g.employmentType] ?? g.employmentType}</span>
                  {g.licenceExpiry && <ExpiryCell iso={g.licenceExpiry} />}
                  {(g.documentsExpiring ?? 0) > 0 && <Pill tone="amber">{g.documentsExpiring} doc{g.documentsExpiring === 1 ? "" : "s"} expiring</Pill>}
                  {g.onboarding && !g.onboarding.complete && <Onboarding o={g.onboarding} />}
                </div>
              </Link>
              <Button variant="ghost" size="icon" aria-label="Delete employee" onClick={() => deleteGuard(g)} className="-mr-1 text-destructive hover:bg-destructive/[0.07]"><Trash2 className="h-5 w-5" /></Button>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Desktop: table */}
      <Card className="hidden md:block">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Compliance</TableHead>
                <TableHead>Licence</TableHead>
                <TableHead>Expires (soonest)</TableHead>
                {hr && <TableHead>Documents</TableHead>}
                {hr && <TableHead>Onboarding</TableHead>}
                <TableHead className="w-12"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">Loading…</TableCell></TableRow>}
              {!isLoading && rows.length === 0 && <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">{filtered || q ? "No one matches." : "No employees yet. Add them one at a time or bulk import a spreadsheet."}</TableCell></TableRow>}
              {rows.map((g) => (
                <TableRow key={g.id}>
                  <TableCell>
                    <Link className="font-medium hover:underline" href={`/guards/${g.id}`}>{g.firstName} {g.lastName}</Link>
                    {!g.active && <span className="ml-1.5 text-[12px] text-muted-foreground">Inactive</span>}
                    <div className="num text-xs text-muted-foreground">{formatPhoneAU(g.phone)}{g.positionTitle ? ` · ${g.positionTitle}` : ""}</div>
                  </TableCell>
                  <TableCell className="text-[13px]">{EMPLOYMENT_LABEL[g.employmentType] ?? g.employmentType}</TableCell>
                  <TableCell title={g.compliance.issues.join(" · ") || undefined}><ComplianceBadge level={g.compliance.level} /></TableCell>
                  <TableCell className="font-mono text-xs">{g.licenceNumber ?? "—"}</TableCell>
                  <TableCell><ExpiryCell iso={g.licenceExpiry} /></TableCell>
                  {hr && <TableCell>{(g.documentsExpiring ?? 0) > 0 ? <Pill tone="amber">{g.documentsExpiring} expiring</Pill> : <span className="text-muted-foreground">—</span>}</TableCell>}
                  {hr && <TableCell><Onboarding o={g.onboarding} /></TableCell>}
                  <TableCell>
                    <Button variant="ghost" size="sm" aria-label="Delete employee" onClick={() => deleteGuard(g)} className="text-destructive hover:bg-destructive/[0.07]"><Trash2 className="h-4 w-4" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {hasNextPage && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm text-muted-foreground">
          <span>Showing {rows.length.toLocaleString("en-AU")} of {total.toLocaleString("en-AU")}</span>
          <Button variant="outline" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>{isFetchingNextPage ? "Loading…" : "Load more"}</Button>
        </div>
      )}

      <GuardFormDialog open={openNew} onOpenChange={setOpenNew} onSaved={refresh} />
      <ImportGuardsDialog open={openImport} onOpenChange={setOpenImport} onDone={refresh} />
    </>
  );
}
