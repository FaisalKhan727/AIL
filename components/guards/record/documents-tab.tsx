"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Pencil, Trash2, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { DataTable, Pill } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { DOC_CATEGORIES, DOC_MAX_BYTES, expiryState } from "@/lib/hr";
import { auDateTime, auDay, fmtBytes, upload } from "./shared";

export interface DocRow {
  id: string; category: string; categoryLabel: string; title: string; fileName: string; mime: string; size: number;
  expiryDate: string | null; visibleToEmployee: boolean; requiresAcknowledgement: boolean;
  acknowledgedAt: string | null; acknowledgedName: string | null; uploadedBy: string; createdAt: string;
}

function Check({ id, label, checked, onChange, disabled, hint }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-[13px]">
      <input id={id} type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-medium">{label}</span>{hint && <span className="block text-[12px] text-muted-foreground">{hint}</span>}</span>
    </label>
  );
}

/** Upload a file to the employee's record. Also used to attach a letter to a warning. */
export function UploadDialog({ guardId, open, onOpenChange, onUploaded, defaultCategory = "CONTRACT", lockCategory }: {
  guardId: string; open: boolean; onOpenChange: (v: boolean) => void; onUploaded: (d: DocRow) => void; defaultCategory?: string; lockCategory?: boolean;
}) {
  const { toast } = useToast();
  const [file, setFile] = React.useState<File | null>(null);
  const [title, setTitle] = React.useState("");
  const [category, setCategory] = React.useState(defaultCategory);
  const [expiry, setExpiry] = React.useState("");
  const [visible, setVisible] = React.useState(false);
  const [ack, setAck] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setFile(null); setTitle(""); setCategory(defaultCategory); setExpiry(""); setVisible(false); setAck(false);
  }, [open, defaultCategory]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    if (file.size > DOC_MAX_BYTES) { toast({ title: "That file is over 10 MB", variant: "error" }); return; }
    const fd = new FormData();
    fd.set("file", file);
    fd.set("title", title);
    fd.set("category", category);
    if (expiry) fd.set("expiryDate", expiry);
    fd.set("visibleToEmployee", String(visible));
    fd.set("requiresAcknowledgement", String(visible && ack));
    setBusy(true);
    try {
      const d = await upload<DocRow>(`/api/guards/${guardId}/documents`, fd);
      toast({ title: "Document uploaded", variant: "success" });
      onUploaded(d);
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Upload failed", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Upload document</DialogTitle>
          <DialogDescription>PDF or photo, up to 10 MB. Only admins with HR access can open it, and every open is logged.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="doc-file">File</Label>
            <Input id="doc-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !title) setTitle(f.name.replace(/\.[a-z0-9]+$/i, "")); }} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_11rem]">
            <div className="space-y-1">
              <Label htmlFor="doc-title">Title</Label>
              <Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="e.g. Employment contract" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="doc-cat">Category</Label>
              <Select id="doc-cat" value={category} onChange={(e) => setCategory(e.target.value)} disabled={lockCategory}>
                {DOC_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="doc-expiry">Expires (optional)</Label>
            <Input id="doc-expiry" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            <p className="text-[12px] text-muted-foreground">Visas, police checks and certificates: the employee and your alert phones are reminded 60, 30 and 14 days before.</p>
          </div>
          <Check id="doc-visible" label="Share with the employee" hint="They can open it in the staff app under Profile → My documents." checked={visible} onChange={(v) => { setVisible(v); if (!v) setAck(false); }} />
          <Check id="doc-ack" label="Ask them to acknowledge it" hint="They confirm they've read it by typing their name. You'll see when." checked={ack} disabled={!visible} onChange={setAck} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!file || busy}><Upload className="h-4 w-4" /> {busy ? "Uploading…" : "Upload"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ doc, onClose, onSaved }: { doc: DocRow | null; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = React.useState({ title: "", category: "OTHER", expiryDate: "", visibleToEmployee: false, requiresAcknowledgement: false });
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (doc) setForm({ title: doc.title, category: doc.category, expiryDate: doc.expiryDate ?? "", visibleToEmployee: doc.visibleToEmployee, requiresAcknowledgement: doc.requiresAcknowledgement });
  }, [doc]);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!doc) return;
    setBusy(true);
    try {
      await api(`/api/hr/documents/${doc.id}`, { method: "PATCH", body: JSON.stringify({ ...form, expiryDate: form.expiryDate || null, requiresAcknowledgement: form.visibleToEmployee && form.requiresAcknowledgement }) });
      toast({ title: "Document updated", variant: "success" });
      onSaved();
      onClose();
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={Boolean(doc)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit document</DialogTitle></DialogHeader>
        <form onSubmit={save} className="space-y-3">
          <div className="space-y-1"><Label htmlFor="ed-title">Title</Label><Input id="ed-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label htmlFor="ed-cat">Category</Label><Select id="ed-cat" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{DOC_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</Select></div>
            <div className="space-y-1"><Label htmlFor="ed-exp">Expires</Label><Input id="ed-exp" type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} /></div>
          </div>
          <Check id="ed-vis" label="Share with the employee" checked={form.visibleToEmployee} onChange={(v) => setForm({ ...form, visibleToEmployee: v, requiresAcknowledgement: v && form.requiresAcknowledgement })} />
          <Check id="ed-ack" label="Ask them to acknowledge it" checked={form.requiresAcknowledgement} disabled={!form.visibleToEmployee || Boolean(doc?.acknowledgedAt)} onChange={(v) => setForm({ ...form, requiresAcknowledgement: v })} hint={doc?.acknowledgedAt ? "Already acknowledged." : undefined} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function useDocuments(guardId: string, enabled = true) {
  return useQuery<{ documents: DocRow[] }>({ queryKey: ["guard-documents", guardId], queryFn: () => api(`/api/guards/${guardId}/documents`), enabled });
}

export function DocumentsTab({ guardId }: { guardId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useDocuments(guardId);
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<DocRow | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["guard-documents", guardId] }); qc.invalidateQueries({ queryKey: ["guard-record", guardId] }); qc.invalidateQueries({ queryKey: ["guard-checklists", guardId] }); };

  async function remove(d: DocRow) {
    if (!confirm(`Delete "${d.title}" from the employee's file? This can't be undone.`)) return;
    try {
      await api(`/api/hr/documents/${d.id}`, { method: "DELETE" });
      toast({ title: "Document deleted", variant: "success" });
      refresh();
    } catch (err) {
      toast({ title: "Couldn't delete", description: err instanceof Error ? err.message : "", variant: "error" });
    }
  }

  if (q.isError) return <ErrorState message={q.error instanceof Error ? q.error.message : undefined} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton rows={4} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">Contracts, policies, IDs, visas, checks and letters. Restricted to HR access; opening a file is logged.</p>
        <Button size="sm" onClick={() => setUploadOpen(true)}><Upload className="h-4 w-4" /> Upload</Button>
      </div>
      <DataTable
        rows={q.data.documents}
        empty="No documents on file."
        cols={[
          { h: "Document", c: (d) => <span className="block min-w-0"><span className="font-medium">{d.title}</span><span className="block text-[12px] text-muted-foreground">{d.categoryLabel} · {fmtBytes(d.size)} · {d.uploadedBy}, {auDay(d.createdAt)}</span></span> },
          { h: "Expires", c: (d) => { const s = expiryState(d.expiryDate); return d.expiryDate ? <span className="flex flex-wrap items-center gap-1"><span className="num">{auDay(d.expiryDate)}</span>{s === "EXPIRED" && <Pill tone="red">Expired</Pill>}{s === "EXPIRING" && <Pill tone="amber">Soon</Pill>}</span> : <span className="text-muted-foreground">—</span>; } },
          { h: "Employee", c: (d) => !d.visibleToEmployee ? <span className="text-muted-foreground">Not shared</span> : !d.requiresAcknowledgement ? <Pill tone="grey">Shared</Pill> : d.acknowledgedAt ? <span data-testid="ack-status"><Pill tone="green">Acknowledged</Pill><span className="mt-0.5 block text-[12px] text-muted-foreground">{d.acknowledgedName}, {auDateTime(d.acknowledgedAt)}</span></span> : <span data-testid="ack-status"><Pill tone="amber">Awaiting acknowledgement</Pill></span> },
          { h: "", className: "text-right", c: (d) => (
            <span className="flex justify-end gap-1">
              <a className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-[13px] text-primary hover:bg-muted" href={`/api/hr/documents/${d.id}/file`} target="_blank" rel="noreferrer">View <ExternalLink className="h-3 w-3" /></a>
              <Button size="sm" variant="ghost" aria-label="Edit document" onClick={() => setEditing(d)}><Pencil className="h-3.5 w-3.5" /></Button>
              <Button size="sm" variant="ghost" aria-label="Delete document" className="text-destructive" onClick={() => remove(d)}><Trash2 className="h-3.5 w-3.5" /></Button>
            </span>
          ) },
        ]}
      />
      <UploadDialog guardId={guardId} open={uploadOpen} onOpenChange={setUploadOpen} onUploaded={refresh} />
      <EditDialog doc={editing} onClose={() => setEditing(null)} onSaved={refresh} />
    </div>
  );
}
