"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, CloudOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { BackLink, NoSites, PhotoInput, SitePicker, useChosenSite } from "@/components/field-ops/guard-site";
import { useFieldQueue } from "@/components/field-ops/guard-safety";
import { newOpId, sendOrQueue } from "@/lib/field-ops/offline-queue";
import { OCCURRENCE_CATEGORIES, OCCURRENCE_LABEL, type OccurrenceCategory } from "@/lib/field-ops/registers";
import { getPosition } from "@/components/guard-app/shift-bits";

interface Entry { id: string; category: OccurrenceCategory; text: string; occurredAt: string; authorName: string; hasPhoto: boolean }
interface Log { site: { id: string; name: string }; entries: Entry[]; handover: Entry[] }

function Book() {
  const { siteId, site, hub, setSite, loading } = useChosenSite();
  const qc = useQueryClient();
  const { toast } = useToast();
  const queued = useFieldQueue("occurrence").filter((q) => q.body.siteId === siteId);
  const { data } = useQuery<Log>({ queryKey: ["m-site-log", siteId], queryFn: () => api(`/api/m/site/log?siteId=${siteId}`), enabled: Boolean(siteId), refetchInterval: 60_000 });
  const [category, setCategory] = React.useState<OccurrenceCategory>("OBSERVATION");
  const [text, setText] = React.useState("");
  const [photo, setPhoto] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  if (loading || !hub) return <p className="text-muted-foreground">Loading…</p>;
  if (!site) return <NoSites />;

  async function add() {
    if (text.trim().length < 2) return toast({ title: "Write what happened first", variant: "error" });
    setBusy(true);
    try {
      const fix = await getPosition();
      const r = await sendOrQueue({
        kind: "occurrence", url: "/api/m/site/log", label: `${OCCURRENCE_LABEL[category]} at ${site!.name}`,
        body: { clientOpId: newOpId(), siteId: site!.id, category, text: text.trim(), occurredAt: new Date().toISOString(), lat: fix?.lat ?? null, lng: fix?.lng ?? null, photo },
      });
      toast({ title: r.queued ? "Saved on this phone" : "Added to the occurrence book", description: r.queued ? "It will send when you're back online." : undefined, variant: "success" });
      setText(""); setPhoto(null);
      await qc.invalidateQueries({ queryKey: ["m-site-log", siteId] });
    } catch (e) {
      toast({ title: "Couldn't add that", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <BackLink href={`/m/site?site=${site.id}`} label="Site" />
      <h1 className="font-display text-2xl font-bold">Occurrence book</h1>
      <SitePicker sites={hub.sites} value={siteId} onChange={setSite} />

      {data && data.handover.length > 0 && (
        <section className="rounded-lg border border-primary/30 bg-primary/[0.05] p-3.5" data-testid="handover">
          <div className="eyebrow mb-1.5">Handover from the last shift</div>
          {data.handover.map((h) => (
            <div key={h.id} className="mt-2 text-sm first:mt-0">
              <div className="whitespace-pre-line">{h.text}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{h.authorName} · {fmtInTz(h.occurredAt, "EEE HH:mm")}</div>
            </div>
          ))}
        </section>
      )}

      <section className="space-y-2.5 rounded-lg border bg-card p-3.5">
        <div className="eyebrow">New entry · {site.name}</div>
        <Select aria-label="Type of entry" value={category} onChange={(e) => setCategory(e.target.value as OccurrenceCategory)} className="h-11" data-testid="log-category">
          {OCCURRENCE_CATEGORIES.map((c) => <option key={c} value={c}>{OCCURRENCE_LABEL[c]}</option>)}
        </Select>
        <Textarea aria-label="What happened" rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} data-testid="log-text"
          placeholder={category === "HANDOVER" ? "What the next guard needs to know" : "What happened, who was involved, what you did"} />
        <PhotoInput value={photo} onChange={setPhoto} testId="log-photo" />
        <Button className="h-12 w-full text-base" disabled={busy} onClick={add} data-testid="log-add">{busy ? "Saving…" : "Add entry"}</Button>
        <p className="text-xs text-muted-foreground">Entries are timestamped and can&apos;t be edited once added. Your client may see them in their portal.</p>
      </section>

      {queued.length > 0 && (
        <p className="flex items-center gap-2 rounded-md bg-warning/10 p-2.5 text-xs" data-testid="log-queued"><CloudOff className="h-4 w-4" /> {queued.length} entr{queued.length === 1 ? "y" : "ies"} saved on this phone, waiting to send.</p>
      )}

      <section>
        <div className="eyebrow mb-2">Last 24 hours</div>
        {!data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.entries.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">Nothing logged here in the last 24 hours.</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card" data-testid="log-entries">
            {data.entries.map((e) => (
              <li key={e.id} className="p-3 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">{OCCURRENCE_LABEL[e.category]}</span>
                  <span className="num text-xs text-muted-foreground">{fmtInTz(e.occurredAt, "EEE HH:mm")}</span>
                </div>
                <div className="mt-1 whitespace-pre-line">{e.text}</div>
                <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">{e.authorName}{e.hasPhoto && <><Camera className="h-3 w-3" /> photo</>}</div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function OccurrenceBookPage() {
  return <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}><Book /></React.Suspense>;
}
