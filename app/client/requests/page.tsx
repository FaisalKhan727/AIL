"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Panel, Pill, useAct, type Tone } from "@/components/ops/kit";
import { REQUEST_KINDS, REQUEST_KIND_LABEL, type RequestKind } from "@/lib/client-portal";
import { Empty, PortalHeading, useClientMe, useFormat } from "@/components/client-portal/shell";
import { DateTimeInput } from "@/components/ui/time-input";

interface Req { id: string; kind: RequestKind; site: string | null; details: string; preferredStart: string | null; preferredEnd: string | null; status: string; response: string | null; createdBy: string; createdAt: string }
const STATUS: Record<string, { label: string; tone: Tone }> = {
  NEW: { label: "Sent", tone: "amber" },
  ACKNOWLEDGED: { label: "In progress", tone: "blue" },
  DONE: { label: "Done", tone: "green" },
  DECLINED: { label: "Declined", tone: "grey" },
};
const iso = (local: string) => (local ? new Date(local).toISOString() : null);

export default function ClientRequests() {
  const f = useFormat();
  const act = useAct();
  const qc = useQueryClient();
  const { data: me } = useClientMe();
  const { data, isLoading, isError, refetch } = useQuery<{ requests: Req[] }>({ queryKey: ["client-requests-mine"], queryFn: () => api(`/api/client/requests`) });
  const blank = { kind: "EXTRA_SHIFT" as RequestKind, siteId: "", details: "", preferredStart: "", preferredEnd: "" };
  const [form, setForm] = React.useState(blank);
  const timed = form.kind === "EXTRA_SHIFT" || form.kind === "CHANGE";

  return (
    <>
      <PortalHeading title="Requests" description="Need an extra guard for an event, different hours, or want to tell us something? Send a request and our team will get back to you here." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Panel title="New request">
          <form className="space-y-3" onSubmit={async (e) => {
            e.preventDefault();
            const body = { kind: form.kind, siteId: form.siteId || null, details: form.details, preferredStart: timed ? iso(form.preferredStart) : null, preferredEnd: timed ? iso(form.preferredEnd) : null };
            if (await act(() => api(`/api/client/requests`, { method: "POST", body: JSON.stringify(body) }), "Request sent", "We'll reply here.")) {
              setForm(blank);
              qc.invalidateQueries({ queryKey: ["client-requests-mine"] });
              qc.invalidateQueries({ queryKey: ["client-overview"] });
            }
          }}>
            <div className="space-y-1.5">
              <Label htmlFor="rq-kind">What do you need?</Label>
              <Select id="rq-kind" value={form.kind} onChange={(e) => setForm((x) => ({ ...x, kind: e.target.value as RequestKind }))}>
                {REQUEST_KINDS.map((k) => <option key={k} value={k}>{REQUEST_KIND_LABEL[k]}</option>)}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rq-site">Location</Label>
              <Select id="rq-site" value={form.siteId} onChange={(e) => setForm((x) => ({ ...x, siteId: e.target.value }))}>
                <option value="">Not about one location</option>
                {me?.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </div>
            {timed && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="rq-start">From</Label><DateTimeInput id="rq-start" aria-label="From" value={form.preferredStart} onChange={(v) => setForm((x) => ({ ...x, preferredStart: v }))} /></div>
                <div className="space-y-1.5"><Label htmlFor="rq-end">To</Label><DateTimeInput id="rq-end" aria-label="To" value={form.preferredEnd} min={form.preferredStart || undefined} onChange={(v) => setForm((x) => ({ ...x, preferredEnd: v }))} /></div>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="rq-details">Details</Label>
              <Textarea id="rq-details" rows={4} required minLength={5} maxLength={3000} placeholder={form.kind === "EXTRA_SHIFT" ? "e.g. Two guards for our end-of-year function, crowd control at the front entrance." : "Tell us what you need."} value={form.details} onChange={(e) => setForm((x) => ({ ...x, details: e.target.value }))} />
            </div>
            <Button type="submit" disabled={form.details.trim().length < 5}>Send request</Button>
          </form>
        </Panel>
        <Panel title="Your requests">
          {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={4} /> : data.requests.length === 0 ? <Empty>You haven&apos;t sent any requests yet.</Empty> : (
            <ul className="-my-2 divide-y">
              {data.requests.map((r) => {
                const s = STATUS[r.status] ?? STATUS.NEW;
                return (
                  <li key={r.id} className="space-y-1 py-3 text-[13px]" data-testid="request-row">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{REQUEST_KIND_LABEL[r.kind] ?? r.kind}</span>
                      {r.site && <span className="text-muted-foreground">· {r.site}</span>}
                      <span className="flex-1" />
                      <Pill tone={s.tone}>{s.label}</Pill>
                    </div>
                    <p className="whitespace-pre-wrap">{r.details}</p>
                    {(r.preferredStart || r.preferredEnd) && <p className="num text-muted-foreground">{f.dateTime(r.preferredStart)} to {f.dateTime(r.preferredEnd)}</p>}
                    <p className="text-[12px] text-muted-foreground">Sent by {r.createdBy}, {f.dateTime(r.createdAt)}</p>
                    {r.response && <p className="rounded-md border bg-muted/40 px-3 py-2"><span className="font-medium">Our reply:</span> {r.response}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
