"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { StatusPill } from "@/components/ops/kit";
import { BackLink, NoSites, SitePicker, useChosenSite } from "@/components/field-ops/guard-site";
import { ASSET_LABEL, type AssetKind } from "@/lib/field-ops/registers";

interface Asset { id: string; kind: AssetKind; label: string; identifier: string | null; state: "IN" | "OUT" | "OVERDUE"; loan: { issuedTo: string; issuedToCompany: string | null; issuedAt: string; dueBackAt: string | null } | null }
interface Resp { site: { id: string; name: string }; assets: Asset[]; staff: { id: string; name: string }[] }

function Keys() {
  const { siteId, site, hub, setSite, loading } = useChosenSite();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<Resp>({ queryKey: ["m-keys", siteId], queryFn: () => api(`/api/m/site/keys?siteId=${siteId}`), enabled: Boolean(siteId) });
  const [issuing, setIssuing] = React.useState<string | null>(null);
  const [to, setTo] = React.useState({ guardId: "", name: "", company: "", hours: "12" });
  const [busy, setBusy] = React.useState(false);

  if (loading || !hub) return <p className="text-muted-foreground">Loading…</p>;
  if (!site) return <NoSites />;

  async function act(a: Asset, action: "issue" | "return") {
    setBusy(true);
    try {
      const staff = data?.staff.find((s) => s.id === to.guardId);
      const body = action === "return" ? { action } : {
        action, issuedTo: staff?.name ?? to.name.trim(), issuedToGuardId: staff?.id ?? null, issuedToCompany: to.company.trim() || null,
        dueBackAt: new Date(Date.now() + Math.max(1, Number(to.hours) || 12) * 3_600_000).toISOString(),
      };
      await api(`/api/m/site/keys/${a.id}`, { method: "POST", body: JSON.stringify(body) });
      toast({ title: action === "issue" ? `${a.label} issued to ${body.issuedTo}` : `${a.label} returned`, variant: "success" });
      setIssuing(null); setTo({ guardId: "", name: "", company: "", hours: "12" });
      await qc.invalidateQueries({ queryKey: ["m-keys", siteId] });
    } catch (e) {
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <BackLink href={`/m/site?site=${site.id}`} label="Site" />
      <h1 className="font-display text-2xl font-bold">Keys and equipment</h1>
      <SitePicker sites={hub.sites} value={siteId} onChange={setSite} />
      {!data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.assets.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No keys or equipment are registered for {site.name}. The office adds them in the console.</p>
      ) : (
        <ul className="space-y-2" data-testid="asset-list">
          {data.assets.map((a) => (
            <li key={a.id} className="rounded-lg border bg-card p-3.5 text-sm">
              <div className="flex items-center gap-2">
                <span className="flex-1">
                  <span className="block font-medium">{a.label}{a.identifier ? <span className="text-muted-foreground"> · {a.identifier}</span> : null}</span>
                  <span className="block text-xs text-muted-foreground">{ASSET_LABEL[a.kind]}</span>
                </span>
                <StatusPill status={a.state === "IN" ? "AVAILABLE" : a.state === "OVERDUE" ? "OVERDUE" : "IN_USE"} />
              </div>
              {a.loan && <p className="mt-1.5 text-xs text-muted-foreground">With {a.loan.issuedTo}{a.loan.issuedToCompany ? ` (${a.loan.issuedToCompany})` : ""} since {fmtInTz(a.loan.issuedAt, "EEE HH:mm")}{a.loan.dueBackAt ? ` · due back ${fmtInTz(a.loan.dueBackAt, "EEE HH:mm")}` : ""}</p>}
              {a.loan ? (
                <Button variant="outline" className="mt-2.5 h-11 w-full" disabled={busy} onClick={() => act(a, "return")} data-testid={`return-${a.label}`}>Mark returned</Button>
              ) : issuing === a.id ? (
                <div className="mt-2.5 space-y-2">
                  <Select aria-label="Staff member" value={to.guardId} onChange={(e) => setTo((t) => ({ ...t, guardId: e.target.value }))} className="h-11">
                    <option value="">Someone else (type a name)</option>
                    {data.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                  {!to.guardId && <Input placeholder="Name" value={to.name} onChange={(e) => setTo((t) => ({ ...t, name: e.target.value }))} className="h-11" data-testid="issue-name" />}
                  {!to.guardId && <Input placeholder="Company (contractor)" value={to.company} onChange={(e) => setTo((t) => ({ ...t, company: e.target.value }))} className="h-11" />}
                  <label className="flex items-center gap-2 text-sm">Due back in <Input type="number" min={1} max={168} value={to.hours} onChange={(e) => setTo((t) => ({ ...t, hours: e.target.value }))} className="h-11 w-20" /> hours</label>
                  <div className="flex gap-2">
                    <Button variant="outline" className="h-11 flex-1" onClick={() => setIssuing(null)}>Cancel</Button>
                    <Button className="h-11 flex-1" disabled={busy || (!to.guardId && to.name.trim().length < 2)} onClick={() => act(a, "issue")} data-testid="issue-confirm">Issue</Button>
                  </div>
                </div>
              ) : (
                <Button className="mt-2.5 h-11 w-full" onClick={() => setIssuing(a.id)} data-testid={`issue-${a.label}`}>Issue</Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function KeysPage() {
  return <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}><Keys /></React.Suspense>;
}
