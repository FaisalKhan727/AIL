"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText, Pencil, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton, ErrorState, EmptyState } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { Pill } from "@/components/ops/kit";
import { LicenceStatusBadge, daysLabel } from "@/components/compliance/licence-status";
import { LicenceFormDialog, type LicenceFormInitial } from "@/components/compliance/licence-form-dialog";
import { VerifyDialog } from "@/components/compliance/verify-dialog";
import { api } from "@/lib/fetcher";
import type { LicenceStatus } from "@/lib/licences";
import type { RegisterResult } from "@/lib/licence-register";
import { Field, Fields, auDateTime, auDay } from "./shared";

interface Lic {
  id: string; type: string; typeLabel: string; typeShort: string; security: boolean;
  number: string; state: string; issueDate: string | null; expiryDate: string | null; daysLeft: number | null;
  status: LicenceStatus; verification: string; source: string;
  verifiedAt: string | null; verifiedBy: string | null; verifyMethod: string | null; verifyNote: string | null;
  document: { name: string; mime: string; uploadedAt: string } | null;
  register: { regulator: string; lookupUrl: string | null; automated: boolean };
  events: { id: string; at: string; actor: string; action: string; detail: string | null }[];
}
interface Resp { licences: Lic[]; legacy: { number: string; expiryDate: string | null } | null }

const SOURCE: Record<string, string> = { GUARD: "Uploaded by the employee", ADMIN: "Entered by the office", IMPORT: "Imported" };
const METHOD: Record<string, string> = { REGISTER: "Register check", MANUAL: "Manual check", API: "Register API" };
const EVENT: Record<string, string> = { CREATED: "Added", UPDATED: "Updated", DOCUMENT: "Document attached", REGISTER_CHECK: "Register lookup", VERIFIED: "Verified", REJECTED: "Rejected", ALERT: "Reminder sent" };

function verificationText(l: Lic) {
  if (l.verification === "VERIFIED") return `Verified${l.verifiedBy ? ` by ${l.verifiedBy}` : ""}${l.verifiedAt ? ` on ${auDateTime(l.verifiedAt)}` : ""}${l.verifyMethod ? ` · ${METHOD[l.verifyMethod] ?? l.verifyMethod}` : ""}`;
  if (l.verification === "REJECTED") return `Rejected${l.verifiedBy ? ` by ${l.verifiedBy}` : ""}${l.verifiedAt ? ` on ${auDateTime(l.verifiedAt)}` : ""}`;
  return "Not verified yet";
}

function DocumentPreview({ l }: { l: Lic }) {
  const [open, setOpen] = React.useState(false);
  if (!l.document) return <span className="text-muted-foreground">No photo or scan</span>;
  const url = `/api/licences/${l.id}/document`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <FileText className="h-4 w-4 text-muted-foreground" />
        <span className="truncate">{l.document.name}</span>
        <span className="text-muted-foreground">· {auDay(l.document.uploadedAt)}</span>
        <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)}>{open ? "Hide" : "View"}</Button>
        <a className="inline-flex items-center gap-1 text-primary hover:underline" href={url} target="_blank" rel="noreferrer">Open <ExternalLink className="h-3 w-3" /></a>
      </div>
      {open && (l.document.mime.startsWith("image/")
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={url} alt={`${l.typeShort} ${l.number}`} className="max-h-[420px] max-w-full rounded-md border object-contain" />
        : <iframe src={url} title={l.document.name} className="h-[480px] w-full rounded-md border" />)}
    </div>
  );
}

export function LicencesTab({ guardId, guardName, onChanged }: { guardId: string; guardName: string; onChanged: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<Resp>({ queryKey: ["guard-licences", guardId], queryFn: () => api(`/api/guards/${guardId}/licences`) });
  const [form, setForm] = React.useState<{ open: boolean; initial?: LicenceFormInitial }>({ open: false });
  const [verifyId, setVerifyId] = React.useState<string | null>(null);
  const [checking, setChecking] = React.useState<string | null>(null);
  const [results, setResults] = React.useState<Record<string, RegisterResult>>({});

  const refresh = () => { qc.invalidateQueries({ queryKey: ["guard-licences", guardId] }); onChanged(); };

  async function recheck(l: Lic) {
    setChecking(l.id);
    try {
      const r = await api<{ register: RegisterResult }>(`/api/licences/${l.id}/check`, { method: "POST" });
      setResults((m) => ({ ...m, [l.id]: r.register }));
      qc.invalidateQueries({ queryKey: ["guard-licences", guardId] });
    } catch (e) {
      toast({ title: "Register check failed", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setChecking(null);
    }
  }

  if (q.isError) return <ErrorState onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton rows={4} />;
  const { licences, legacy } = q.data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">Every credential {guardName} holds, with how and when it was checked.</p>
        <Button size="sm" onClick={() => setForm({ open: true })}><Plus className="h-4 w-4" /> Add licence</Button>
      </div>

      {licences.length === 0 && (
        legacy ? (
          <div className="rounded-lg border bg-card p-4 text-[13px]">
            <div className="mb-2 flex items-center gap-2"><span className="font-medium">Licence on the employee record</span><Pill tone="grey">Not in the registry</Pill></div>
            <Fields>
              <Field label="Number"><span className="font-mono">{legacy.number}</span></Field>
              <Field label="Expires">{auDay(legacy.expiryDate)}</Field>
            </Fields>
            <p className="mt-3 text-muted-foreground">Add it as a licence to record its type and state, attach a photo and verify it.</p>
            <Button className="mt-3" size="sm" variant="outline" onClick={() => setForm({ open: true, initial: { number: legacy.number, expiryDate: legacy.expiryDate } })}>Add to registry</Button>
          </div>
        ) : <EmptyState title="No licences on file">Add their security licence and any certificates, or ask them to upload a photo from the staff app.</EmptyState>
      )}

      {licences.map((l) => {
        const res = results[l.id];
        return (
          <section key={l.id} className="rounded-lg border bg-card" data-testid="licence-card">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold">{l.typeLabel}</h3>
                <div className="font-mono text-[12px] text-muted-foreground">{l.number} · {l.state}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <LicenceStatusBadge status={l.status} />
                <Button size="sm" variant="outline" onClick={() => setForm({ open: true, initial: { id: l.id, type: l.type, number: l.number, state: l.state, issueDate: l.issueDate, expiryDate: l.expiryDate } })}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
                <Button size="sm" variant={l.status === "UNVERIFIED" ? "default" : "outline"} onClick={() => setVerifyId(l.id)}>{l.status === "UNVERIFIED" ? "Verify" : "Review"}</Button>
              </div>
            </header>
            <div className="space-y-4 p-4">
              <Fields>
                <Field label="Type">{l.typeLabel}</Field>
                <Field label="Number"><span className="font-mono">{l.number}</span></Field>
                <Field label="Issuing state">{l.state}</Field>
                <Field label="Issued">{auDay(l.issueDate)}</Field>
                <Field label="Expires">{auDay(l.expiryDate)}{l.daysLeft !== null && <span className="ml-1.5 text-muted-foreground">({daysLabel(l.daysLeft)})</span>}</Field>
                <Field label="Source">{SOURCE[l.source] ?? l.source}</Field>
                <Field label="Verification" className="sm:col-span-2">{verificationText(l)}{l.verifyNote && <span className="block text-muted-foreground">“{l.verifyNote}”</span>}</Field>
                <Field label="Register">
                  {l.register.lookupUrl ? <a className="inline-flex items-center gap-1 text-primary hover:underline" href={l.register.lookupUrl} target="_blank" rel="noreferrer">{l.register.regulator} <ExternalLink className="h-3 w-3" /></a> : l.register.regulator}
                </Field>
              </Fields>
              {l.register.automated && (
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <Button size="sm" variant="outline" disabled={checking === l.id} onClick={() => recheck(l)}><RefreshCw className="h-3.5 w-3.5" /> {checking === l.id ? "Checking…" : "Re-check register"}</Button>
                  {res && <span className={res.outcome === "CONFIRMED" ? "text-success" : res.outcome === "MISMATCH" || res.outcome === "NOT_FOUND" ? "text-destructive" : "text-muted-foreground"}>{res.summary}</span>}
                </div>
              )}
              <div className="text-[13px]"><div className="mb-1 text-[12px] font-medium text-muted-foreground">Photo or scan</div><DocumentPreview l={l} /></div>
              <details className="text-[13px]">
                <summary className="cursor-pointer text-[12px] font-medium text-muted-foreground">History ({l.events.length})</summary>
                <ol className="mt-2 space-y-1.5 border-l pl-3">
                  {l.events.map((e) => (
                    <li key={e.id}><span className="num text-muted-foreground">{auDateTime(e.at)}</span> · <span className="font-medium">{EVENT[e.action] ?? e.action}</span> by {e.actor}{e.detail ? <span className="text-muted-foreground"> · {e.detail}</span> : null}</li>
                  ))}
                </ol>
              </details>
            </div>
          </section>
        );
      })}

      <LicenceFormDialog
        open={form.open}
        onOpenChange={(open) => setForm((f) => ({ ...f, open }))}
        guards={[{ id: guardId, name: guardName }]}
        fixedGuardId={guardId}
        initial={form.initial}
        onSaved={refresh}
      />
      <VerifyDialog licenceId={verifyId} onClose={() => setVerifyId(null)} onDone={refresh} />
    </div>
  );
}
