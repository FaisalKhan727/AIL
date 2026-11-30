"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Plus } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { Pill, useAct } from "@/components/ops/kit";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { api } from "@/lib/fetcher";
import { fmtInTz, todayLocal } from "@/lib/date";
import { OCCURRENCE_CATEGORIES, OCCURRENCE_LABEL, PORTAL_DAR_KEY, REPORT_DAR_KEY, type OccurrenceCategory } from "@/lib/field-ops/registers";
import { useFieldSettings } from "@/components/field-ops/use-field-settings";

interface Entry { id: string; siteId: string; siteName: string; category: OccurrenceCategory; text: string; occurredAt: string; authorName: string; guardId: string | null; clientVisible: boolean; reviewedAt: string | null; reviewedBy: string | null; recordedOffline: boolean; hasPhoto: boolean }

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function Sharing() {
  const { data, save } = useFieldSettings();
  const act = useAct();
  if (!data) return null;
  const s = data.settings;
  const toggle = (key: string, on: boolean) => act(() => save({ settings: { [key]: on } }), "Saved");
  return (
    <div className="mb-4 flex flex-wrap gap-x-6 gap-y-2 rounded-lg border bg-card px-4 py-3 text-[13px]">
      <label className="flex items-center gap-2" title={data.canEditPortal ? undefined : "Only an owner can change this"}>
        <input type="checkbox" disabled={!data.canEditPortal} checked={s[PORTAL_DAR_KEY] !== "false"} onChange={(e) => toggle(PORTAL_DAR_KEY, e.target.checked)} data-testid="share-dar" />
        Clients see entries at their locations in the client portal
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={s[REPORT_DAR_KEY] !== "false"} onChange={(e) => toggle(REPORT_DAR_KEY, e.target.checked)} />
        Include in service reports
      </label>
    </div>
  );
}

export default function OccurrenceBookPage() {
  const qc = useQueryClient();
  const act = useAct();
  // Open-ended "to": a browser whose clock is in another timezone must still see today's entries.
  const today = todayLocal();
  const [f, setF] = React.useState({ siteId: "", category: "", from: addDays(today, -6), to: "", q: "", review: "" });
  const q = useDebouncedValue(f.q, 300);
  const params = new URLSearchParams(Object.entries({ ...f, q }).filter(([, v]) => v) as [string, string][]);
  const { data, isLoading, isError, refetch } = useQuery<{ entries: Entry[] }>({ queryKey: ["occurrence", params.toString()], queryFn: () => api(`/api/occurrence?${params}`) });
  const sites = useQuery<{ sites: { siteId: string; name: string }[] }>({ queryKey: ["field-settings"], queryFn: () => api(`/api/field-ops/settings`) });
  const [adding, setAdding] = React.useState(false);
  const [draft, setDraft] = React.useState({ siteId: "", category: "OBSERVATION", text: "", clientVisible: true });
  const [photo, setPhoto] = React.useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["occurrence"] });

  return (
    <>
      <PageHeader
        title="Occurrence book"
        description="Daily activity reports: timestamped entries guards log during their shifts, handover notes, and entries added by the office. Entries can't be edited; mark them reviewed or hide internal ones from the client."
        actions={<Button onClick={() => setAdding(true)}><Plus /> Add entry</Button>}
      />
      <Sharing />
      <div className="mb-4 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Select aria-label="Location" value={f.siteId} onChange={(e) => setF({ ...f, siteId: e.target.value })}>
          <option value="">All locations</option>
          {sites.data?.sites.map((s) => <option key={s.siteId} value={s.siteId}>{s.name}</option>)}
        </Select>
        <Select aria-label="Type" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          <option value="">All types</option>
          {OCCURRENCE_CATEGORIES.map((c) => <option key={c} value={c}>{OCCURRENCE_LABEL[c]}</option>)}
        </Select>
        <Input type="date" aria-label="From" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        <Input type="date" aria-label="To" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        <Select aria-label="Review" value={f.review} onChange={(e) => setF({ ...f, review: e.target.value })}>
          <option value="">Reviewed or not</option>
          <option value="pending">Not reviewed</option>
        </Select>
        <Input placeholder="Search text or author" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
      </div>

      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={6} /> : data.entries.length === 0 ? (
        <p className="rounded-lg border bg-card px-4 py-10 text-center text-[13px] text-muted-foreground">No entries match.</p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card" data-testid="occurrence-list">
          {data.entries.map((e) => (
            <li key={e.id} className="flex flex-col gap-1 px-4 py-3 text-[13px] md:flex-row md:gap-4">
              <div className="num w-36 shrink-0 text-muted-foreground">{fmtInTz(e.occurredAt, "EEE d MMM HH:mm")}</div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone={e.category === "HANDOVER" ? "blue" : e.category === "MAINTENANCE" ? "amber" : "grey"}>{OCCURRENCE_LABEL[e.category]}</Pill>
                  <span className="font-medium">{e.siteName}</span>
                  <span className="text-muted-foreground">· {e.authorName}{e.recordedOffline ? " · saved offline" : ""}</span>
                  {!e.clientVisible && <Pill tone="grey">Internal</Pill>}
                </div>
                <p className="mt-1 whitespace-pre-line">{e.text}</p>
                {e.hasPhoto && <a href={`/api/occurrence/${e.id}/photo`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[12px] text-cyan hover:underline"><Camera className="h-3.5 w-3.5" /> Photo</a>}
              </div>
              <div className="flex shrink-0 flex-wrap items-start gap-1">
                {e.reviewedAt ? <span className="text-[12px] text-muted-foreground">Reviewed by {e.reviewedBy}</span> : (
                  <Button size="sm" variant="outline" data-testid="review" onClick={() => act(async () => { await api(`/api/occurrence/${e.id}`, { method: "PATCH", body: JSON.stringify({ reviewed: true }) }); refresh(); })}>Mark reviewed</Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => act(async () => { await api(`/api/occurrence/${e.id}`, { method: "PATCH", body: JSON.stringify({ clientVisible: !e.clientVisible }) }); refresh(); }, e.clientVisible ? "Hidden from the client" : "Shown to the client")}>{e.clientVisible ? "Hide from client" : "Show to client"}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add an entry</DialogTitle>
            <DialogDescription>For something reported to the office, e.g. by phone. It&apos;s timestamped now and shows your name.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5"><Label htmlFor="o-site">Location</Label>
              <Select id="o-site" value={draft.siteId} onChange={(e) => setDraft({ ...draft, siteId: e.target.value })}>
                <option value="">Choose…</option>
                {sites.data?.sites.map((s) => <option key={s.siteId} value={s.siteId}>{s.name}</option>)}
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="o-cat">Type</Label>
              <Select id="o-cat" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })}>
                {OCCURRENCE_CATEGORIES.map((c) => <option key={c} value={c}>{OCCURRENCE_LABEL[c]}</option>)}
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="o-text">Entry</Label><Textarea id="o-text" rows={4} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} /></div>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={draft.clientVisible} onChange={(e) => setDraft({ ...draft, clientVisible: e.target.checked })} /> Client can see this entry</label>
            <input type="file" accept="image/*" className="text-[13px]" onChange={async (e) => { const file = e.target.files?.[0]; if (file) setPhoto((await (await import("@/lib/file-to-dataurl")).fileToDataUrl(file)).dataUrl); }} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdding(false)}>Cancel</Button>
            <Button onClick={async () => { if (await act(async () => { await api(`/api/occurrence`, { method: "POST", body: JSON.stringify({ ...draft, photo }) }); refresh(); }, "Entry added")) { setAdding(false); setDraft({ siteId: "", category: "OBSERVATION", text: "", clientVisible: true }); setPhoto(null); } }}>Add entry</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
