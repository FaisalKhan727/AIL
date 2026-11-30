"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Download, Plus } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { DataTable, Pill, Tabs } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import type { FieldType, FormField } from "@/lib/field-ops/forms";

interface Form { id: string; name: string; description: string | null; fields: FormField[]; siteIds: string[]; active: boolean; notifyOnSubmit: boolean; attachToReport: boolean; version: number; updatedAt: string; submissions: number }
interface Sub { id: string; templateId: string; form: string; version: number; siteName: string | null; submittedBy: string; submittedAt: string; recordedOffline: boolean; files: number; preview: string }
interface Detail { id: string; form: string; siteName: string | null; submittedBy: string; submittedAt: string; receivedAt: string; recordedOffline: boolean; lat: number | null; lng: number | null; answers: { id: string; label: string; type: FieldType; value: unknown; fileId: string | null }[] }
type Tab = "forms" | "submissions";

function show(a: Detail["answers"][number]): React.ReactNode {
  const v = a.value;
  if (v === null || v === undefined || v === "") return <span className="text-muted-foreground">—</span>;
  if (a.type === "yesno") return v ? "Yes" : "No";
  if (a.type === "location") { const o = v as { lat: number; lng: number }; return <a className="text-cyan hover:underline" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${o.lat},${o.lng}`}>{o.lat.toFixed(5)}, {o.lng.toFixed(5)}</a>; }
  return Array.isArray(v) ? v.join(", ") : String(v);
}

export default function FormsPage() {
  const router = useRouter();
  const [tab, setTab] = React.useState<Tab>("forms");
  const forms = useQuery<{ forms: Form[]; sites: { id: string; name: string }[] }>({ queryKey: ["forms"], queryFn: () => api(`/api/forms`) });
  const [f, setF] = React.useState({ formId: "", siteId: "", from: "", to: "", q: "" });
  const q = useDebouncedValue(f.q, 300);
  const params = new URLSearchParams(Object.entries({ ...f, q }).filter(([, v]) => v) as [string, string][]);
  const subs = useQuery<{ submissions: Sub[] }>({ queryKey: ["form-subs", params.toString()], queryFn: () => api(`/api/form-submissions?${params}`), enabled: tab === "submissions" });
  const [open, setOpen] = React.useState<string | null>(null);
  const detail = useQuery<Detail>({ queryKey: ["form-sub", open], queryFn: () => api(`/api/form-submissions/${open}`), enabled: Boolean(open) });
  const siteName = new Map(forms.data?.sites.map((s) => [s.id, s.name]));

  return (
    <>
      <PageHeader
        title="Forms"
        description="Build your own checklists and forms (vehicle checks, fire equipment, site checks) with photos, signatures and location. Staff fill them in on the staff app, also offline."
        actions={<Button asChild><Link href="/forms/new"><Plus /> New form</Link></Button>}
      />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: "forms", label: "Forms", count: forms.data?.forms.length }, { key: "submissions", label: "Submissions" }]} />
      {tab === "forms" && (
        <DataTable<Form>
          loading={forms.isLoading} error={forms.isError} onRetry={() => forms.refetch()} rows={forms.data?.forms ?? []} pageSize={25}
          empty="No forms yet. Start from a blank form or one of the examples."
          onRow={(r) => router.push(`/forms/${r.id}`)}
          cols={[
            { h: "Form", c: (r) => <span><span className="font-medium">{r.name}</span>{r.description && <span className="block text-[12px] text-muted-foreground">{r.description}</span>}</span> },
            { h: "Fields", c: (r) => <span className="num">{r.fields.filter((x) => x.type !== "heading").length}</span> },
            { h: "Where", c: (r) => (r.siteIds.length ? r.siteIds.map((id) => siteName.get(id) ?? "").filter(Boolean).join(", ") : "All locations") },
            { h: "Options", c: (r) => <span className="flex flex-wrap gap-1">{r.notifyOnSubmit && <Pill tone="blue">Notify</Pill>}{r.attachToReport && <Pill tone="blue">Service report</Pill>}{!r.active && <Pill tone="grey">Off</Pill>}</span> },
            { h: "Submissions", c: (r) => <span className="num">{r.submissions}</span> },
          ]}
        />
      )}
      {tab === "submissions" && (
        <>
          <div className="mb-3 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Select aria-label="Form" value={f.formId} onChange={(e) => setF({ ...f, formId: e.target.value })}>
              <option value="">All forms</option>
              {forms.data?.forms.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
            <Select aria-label="Location" value={f.siteId} onChange={(e) => setF({ ...f, siteId: e.target.value })}>
              <option value="">All locations</option>
              {forms.data?.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Input type="date" aria-label="From" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
            <Input type="date" aria-label="To" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
            <Input placeholder="Search answers" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} data-testid="sub-search" />
            <Button variant="outline" asChild><a href={`/api/form-submissions?${params}&format=csv`}><Download /> Export CSV</a></Button>
          </div>
          <DataTable<Sub>
            loading={subs.isLoading} error={subs.isError} onRetry={() => subs.refetch()} rows={subs.data?.submissions ?? []} pageSize={25}
            empty="No submissions match." onRow={(r) => setOpen(r.id)}
            cols={[
              { h: "Submitted", c: (r) => <span className="num">{fmtInTz(r.submittedAt, "d MMM HH:mm")}{r.recordedOffline && <span className="block text-[12px] text-muted-foreground">saved offline</span>}</span> },
              { h: "Form", c: (r) => <span className="font-medium">{r.form}</span> },
              { h: "Location", c: (r) => r.siteName ?? "—" },
              { h: "By", c: (r) => r.submittedBy },
              { h: "Answers", c: (r) => <span className="line-clamp-2 text-muted-foreground">{r.preview}{r.files ? ` · ${r.files} file${r.files === 1 ? "" : "s"}` : ""}</span> },
            ]}
          />
        </>
      )}
      <Dialog open={Boolean(open)} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>{detail.data?.form ?? "Submission"}</DialogTitle></DialogHeader>
          {detail.data && (
            <div className="space-y-3 text-[13px]" data-testid="sub-detail">
              <p className="text-muted-foreground">{detail.data.submittedBy}{detail.data.siteName ? ` · ${detail.data.siteName}` : ""} · {fmtInTz(detail.data.submittedAt, "d MMM yyyy HH:mm")}{detail.data.recordedOffline ? ` · saved offline, received ${fmtInTz(detail.data.receivedAt, "HH:mm")}` : ""}</p>
              <dl className="divide-y rounded-md border">
                {detail.data.answers.map((a) => (
                  <div key={a.id} className="grid gap-1 px-3 py-2 sm:grid-cols-[14rem_1fr]">
                    <dt className="font-medium">{a.label}</dt>
                    <dd>{a.fileId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/form-submissions/${detail.data!.id}/files/${a.fileId}`} alt={a.label} className={a.type === "signature" ? "h-24 rounded border bg-white" : "max-h-64 rounded border"} data-testid={`file-${a.type}`} />
                    ) : show(a)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
