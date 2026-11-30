"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CloudOff, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { BackLink, NoSites, PhotoInput, SitePicker, useChosenSite } from "@/components/field-ops/guard-site";
import { useFieldQueue } from "@/components/field-ops/guard-safety";
import { newOpId, sendOrQueue } from "@/lib/field-ops/offline-queue";

interface Visitor { id: string; name: string; company: string | null; host: string | null; purpose: string | null; badgeNo: string | null; vehicleRego: string | null; signedInAt: string; signedOutAt: string | null; signedInBy: string }
interface Resp { site: { id: string; name: string }; onSite: Visitor[]; left: Visitor[] }

const EMPTY = { name: "", company: "", host: "", purpose: "", badgeNo: "", vehicleRego: "", phone: "" };

function Visitors() {
  const { siteId, site, hub, setSite, loading } = useChosenSite();
  const qc = useQueryClient();
  const { toast } = useToast();
  const queued = useFieldQueue("visitor").filter((q) => q.body.siteId === siteId);
  const { data } = useQuery<Resp>({ queryKey: ["m-visitors", siteId], queryFn: () => api(`/api/m/site/visitors?siteId=${siteId}`), enabled: Boolean(siteId), refetchInterval: 30_000 });
  const [form, setForm] = React.useState(EMPTY);
  const [photo, setPhoto] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);

  if (loading || !hub) return <p className="text-muted-foreground">Loading…</p>;
  if (!site) return <NoSites />;
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function signIn() {
    if (form.name.trim().length < 2) return toast({ title: "Enter the visitor's name", variant: "error" });
    setBusy("in");
    try {
      const r = await sendOrQueue({ kind: "visitor", url: "/api/m/site/visitors", label: `Visitor ${form.name.trim()}`, body: { clientOpId: newOpId(), siteId: site!.id, ...form, signedInAt: new Date().toISOString(), photo } });
      toast({ title: r.queued ? "Sign-in saved on this phone" : `${form.name.trim()} signed in`, variant: "success" });
      setForm(EMPTY); setPhoto(null); setOpen(false);
      await qc.invalidateQueries({ queryKey: ["m-visitors", siteId] });
      qc.invalidateQueries({ queryKey: ["m-site"] });
    } catch (e) {
      toast({ title: "Couldn't sign them in", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function signOut(v: Visitor) {
    setBusy(v.id);
    try {
      await api(`/api/m/site/visitors/${v.id}`, { method: "POST", body: JSON.stringify({ at: new Date().toISOString() }) });
      toast({ title: `${v.name} signed out`, variant: "success" });
      await qc.invalidateQueries({ queryKey: ["m-visitors", siteId] });
      qc.invalidateQueries({ queryKey: ["m-site"] });
    } catch (e) {
      toast({ title: "Couldn't sign them out", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <BackLink href={`/m/site?site=${site.id}`} label="Site" />
      <h1 className="font-display text-2xl font-bold">Visitors</h1>
      <SitePicker sites={hub.sites} value={siteId} onChange={setSite} />

      {open ? (
        <section className="space-y-2.5 rounded-lg border bg-card p-3.5">
          <div className="eyebrow">Sign in a visitor · {site.name}</div>
          <Input placeholder="Full name" value={form.name} onChange={set("name")} className="h-11" data-testid="v-name" />
          <Input placeholder="Company" value={form.company} onChange={set("company")} className="h-11" data-testid="v-company" />
          <Input placeholder="Visiting (host)" value={form.host} onChange={set("host")} className="h-11" data-testid="v-host" />
          <Input placeholder="Purpose" value={form.purpose} onChange={set("purpose")} className="h-11" />
          <div className="grid grid-cols-2 gap-2">
            <Input placeholder="Badge no." value={form.badgeNo} onChange={set("badgeNo")} className="h-11" data-testid="v-badge" />
            <Input placeholder="Vehicle rego" value={form.vehicleRego} onChange={set("vehicleRego")} className="h-11" />
          </div>
          <Input placeholder="Mobile (optional)" type="tel" value={form.phone} onChange={set("phone")} className="h-11" />
          <PhotoInput value={photo} onChange={setPhoto} label="Photo (optional)" />
          <div className="flex gap-2">
            <Button variant="outline" className="h-12 flex-1" onClick={() => setOpen(false)}>Cancel</Button>
            <Button className="h-12 flex-1 text-base" disabled={busy !== null} onClick={signIn} data-testid="v-sign-in">{busy === "in" ? "Signing in…" : "Sign in"}</Button>
          </div>
        </section>
      ) : (
        <Button className="h-12 w-full text-base" onClick={() => setOpen(true)} data-testid="v-open"><UserPlus className="h-4 w-4" /> Sign in a visitor</Button>
      )}

      {queued.length > 0 && <p className="flex items-center gap-2 rounded-md bg-warning/10 p-2.5 text-xs"><CloudOff className="h-4 w-4" /> {queued.length} sign-in{queued.length === 1 ? "" : "s"} saved on this phone, waiting to send.</p>}

      <section data-testid="on-site">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="eyebrow">On site now</span>
          <span className="num text-sm font-semibold" data-testid="on-site-count">{data?.onSite.length ?? 0}</span>
        </div>
        {!data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.onSite.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No visitors signed in.</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card">
            {data.onSite.map((v) => (
              <li key={v.id} className="flex items-center gap-3 p-3 text-sm">
                <span className="flex-1">
                  <span className="block font-medium">{v.name}{v.badgeNo ? <span className="text-muted-foreground"> · badge {v.badgeNo}</span> : null}</span>
                  <span className="block text-xs text-muted-foreground">{[v.company, v.host && `visiting ${v.host}`].filter(Boolean).join(" · ") || "—"} · in {fmtInTz(v.signedInAt, "HH:mm")}</span>
                </span>
                <Button variant="outline" className="h-10" disabled={busy !== null} onClick={() => signOut(v)} data-testid={`v-out-${v.name}`}>Sign out</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data && data.left.length > 0 && (
        <section>
          <div className="eyebrow mb-2">Signed out today</div>
          <ul className="divide-y rounded-lg border bg-card">
            {data.left.map((v) => (
              <li key={v.id} className="flex items-baseline justify-between gap-2 p-3 text-sm">
                <span>{v.name}<span className="block text-xs text-muted-foreground">{v.company ?? ""}</span></span>
                <span className="num text-xs text-muted-foreground">{fmtInTz(v.signedInAt, "HH:mm")}–{v.signedOutAt ? fmtInTz(v.signedOutAt, "HH:mm") : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export default function VisitorsPage() {
  return <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}><Visitors /></React.Suspense>;
}
