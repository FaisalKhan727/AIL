"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Printer } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { DataTable, StatusPill, Tabs, useAct } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { ASSET_KINDS, ASSET_LABEL, PORTAL_VISITORS_KEY, type AssetKind } from "@/lib/field-ops/registers";
import { useFieldSettings } from "@/components/field-ops/use-field-settings";
import { DateTimeInput } from "@/components/ui/time-input";

interface Visitor { id: string; siteId: string; siteName?: string; name: string; company: string | null; host: string | null; purpose: string | null; badgeNo: string | null; vehicleRego: string | null; phone: string | null; signedInAt: string; signedInBy: string; signedOutAt: string | null; signedOutBy: string | null; hasPhoto: boolean }
interface VResp { rollCall: { total: number; sites: { siteId: string; siteName: string; count: number; people: Visitor[] }[] }; log: Visitor[] }
interface Asset { id: string; siteId: string; siteName: string; kind: AssetKind; label: string; identifier: string | null; notes: string | null; active: boolean; state: "IN" | "OUT" | "OVERDUE"; loan: { issuedTo: string; issuedToCompany: string | null; issuedAt: string; issuedBy: string; dueBackAt: string | null } | null }
interface Loan { id: string; label: string; kind: AssetKind; siteName: string; issuedTo: string; issuedToCompany: string | null; issuedAt: string; issuedBy: string; dueBackAt: string | null; returnedAt: string | null; returnedBy: string | null }
type Tab = "onsite" | "log" | "keys" | "loans";

const t = (iso: string | null) => (iso ? fmtInTz(iso, "d MMM HH:mm") : "—");

export default function VisitorsPage() {
  const qc = useQueryClient();
  const act = useAct();
  const [tab, setTab] = React.useState<Tab>("onsite");
  const [siteId, setSiteId] = React.useState("");
  const [search, setSearch] = React.useState("");
  const settings = useFieldSettings();
  const v = useQuery<VResp>({ queryKey: ["visitors", siteId, search], queryFn: () => api(`/api/visitors?${new URLSearchParams({ ...(siteId ? { siteId } : {}), ...(search ? { q: search } : {}) })}`), refetchInterval: 30_000 });
  const a = useQuery<{ assets: Asset[]; loans: Loan[] }>({ queryKey: ["assets", siteId], queryFn: () => api(`/api/assets${siteId ? `?siteId=${siteId}` : ""}`) });
  const [newItem, setNewItem] = React.useState<{ siteId: string; kind: AssetKind; label: string; identifier: string } | null>(null);
  const [issue, setIssue] = React.useState<{ asset: Asset; issuedTo: string; company: string; due: string } | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["visitors"] }); qc.invalidateQueries({ queryKey: ["assets"] }); };
  const sites = settings.data?.sites ?? [];
  const overdue = a.data?.assets.filter((x) => x.state === "OVERDUE").length ?? 0;

  return (
    <>
      <PageHeader
        title="Visitors and keys"
        description="Visitor sign-ins recorded by guards at each location, the on-site list for roll-calls and evacuations, and keys, cards and radios with who has them."
        actions={tab === "onsite" ? <Button variant="outline" onClick={() => window.print()}><Printer /> Print roll-call</Button> : tab === "keys" ? <Button onClick={() => setNewItem({ siteId: siteId || sites[0]?.siteId || "", kind: "KEY", label: "", identifier: "" })}><Plus /> Add item</Button> : undefined}
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select aria-label="Location" className="w-64" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
          <option value="">All locations</option>
          {sites.map((s) => <option key={s.siteId} value={s.siteId}>{s.name}</option>)}
        </Select>
        {tab === "log" && <Input className="w-64" placeholder="Search name, company, badge, rego" value={search} onChange={(e) => setSearch(e.target.value)} />}
        {settings.data && (
          <label className="ml-auto flex items-center gap-2 text-[13px]" title={settings.data.canEditPortal ? undefined : "Only an owner can change this"}>
            <input type="checkbox" disabled={!settings.data.canEditPortal} checked={settings.data.settings[PORTAL_VISITORS_KEY] === "true"} onChange={(e) => act(() => settings.save({ settings: { [PORTAL_VISITORS_KEY]: e.target.checked } }), "Saved")} data-testid="share-visitors" />
            Share the visitor log with clients
          </label>
        )}
      </div>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { key: "onsite", label: "On site now", count: v.data?.rollCall.total },
        { key: "log", label: "Visitor log" },
        { key: "keys", label: overdue ? `Keys and assets (${overdue} overdue)` : "Keys and assets", count: a.data?.assets.length },
        { key: "loans", label: "Issue history" },
      ]} />

      {tab === "onsite" && (v.isError ? <ErrorState onRetry={() => v.refetch()} /> : !v.data ? <Skeleton rows={4} /> : v.data.rollCall.total === 0 ? (
        <p className="rounded-lg border bg-card px-4 py-10 text-center text-[13px] text-muted-foreground">No visitors are signed in.</p>
      ) : (
        <div className="space-y-4" data-testid="roll-call">
          <p className="text-[13px]"><span className="num font-semibold" data-testid="roll-call-total">{v.data.rollCall.total}</span> visitor{v.data.rollCall.total === 1 ? "" : "s"} on site as of {fmtInTz(new Date(), "HH:mm")}. Staff on duty are on Live operations.</p>
          {v.data.rollCall.sites.map((s) => (
            <section key={s.siteId} className="break-inside-avoid rounded-lg border bg-card">
              <header className="flex items-center justify-between border-b px-4 py-2 text-[13px] font-semibold"><span>{s.siteName}</span><span className="num">{s.count}</span></header>
              <table className="w-full text-[13px]">
                <tbody>
                  {s.people.map((p) => (
                    <tr key={p.id} className="border-t first:border-t-0">
                      <td className="w-8 px-3 py-2"><input type="checkbox" aria-label={`${p.name} accounted for`} /></td>
                      <td className="py-2 pr-3 font-medium">{p.name}</td>
                      <td className="py-2 pr-3 text-muted-foreground">{p.company ?? ""}</td>
                      <td className="py-2 pr-3 text-muted-foreground">{p.host ? `visiting ${p.host}` : ""}</td>
                      <td className="num py-2 pr-3">{p.badgeNo ?? ""}</td>
                      <td className="num py-2 pr-3 text-muted-foreground">in {fmtInTz(p.signedInAt, "HH:mm")}</td>
                      <td className="py-2 pr-3 text-right print:hidden"><Button size="sm" variant="outline" onClick={() => act(async () => { await api(`/api/visitors/${p.id}`, { method: "PATCH", body: JSON.stringify({ action: "sign-out" }) }); refresh(); }, `${p.name} signed out`)}>Sign out</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      ))}

      {tab === "log" && (
        <DataTable<Visitor>
          loading={v.isLoading} error={v.isError} onRetry={() => v.refetch()} rows={v.data?.log ?? []} empty="No visitors in the last 7 days." pageSize={25}
          cols={[
            { h: "In", c: (r) => <span className="num">{t(r.signedInAt)}</span> },
            { h: "Out", c: (r) => <span className="num">{r.signedOutAt ? fmtInTz(r.signedOutAt, "HH:mm") : <StatusPill status="ON_SITE" />}</span> },
            { h: "Visitor", c: (r) => <span><span className="font-medium">{r.name}</span>{r.hasPhoto && <a className="ml-1.5 text-[12px] text-cyan hover:underline" href={`/api/visitors/${r.id}/photo`} target="_blank" rel="noreferrer">photo</a>}<span className="block text-[12px] text-muted-foreground">{[r.company, r.phone].filter(Boolean).join(" · ")}</span></span> },
            { h: "Visiting", c: (r) => <span>{r.host ?? "—"}<span className="block text-[12px] text-muted-foreground">{r.purpose ?? ""}</span></span> },
            { h: "Badge / rego", c: (r) => <span className="num">{[r.badgeNo, r.vehicleRego].filter(Boolean).join(" · ") || "—"}</span> },
            { h: "Location", c: (r) => r.siteName },
            { h: "Signed in by", c: (r) => <span className="text-muted-foreground">{r.signedInBy}</span> },
          ]}
        />
      )}

      {tab === "keys" && (
        <DataTable<Asset>
          loading={a.isLoading} error={a.isError} onRetry={() => a.refetch()} rows={a.data?.assets ?? []} empty="No keys or equipment registered. Add the items held at each location." pageSize={25}
          cols={[
            { h: "Item", c: (r) => <span><span className="font-medium">{r.label}</span>{r.identifier ? <span className="text-muted-foreground"> · {r.identifier}</span> : null}{!r.active && <span className="text-muted-foreground"> (retired)</span>}<span className="block text-[12px] text-muted-foreground">{ASSET_LABEL[r.kind]}</span></span> },
            { h: "Location", c: (r) => r.siteName },
            { h: "Status", c: (r) => <StatusPill status={r.state === "IN" ? "AVAILABLE" : r.state === "OVERDUE" ? "OVERDUE" : "IN_USE"} /> },
            { h: "With", c: (r) => (r.loan ? <span>{r.loan.issuedTo}{r.loan.issuedToCompany ? ` (${r.loan.issuedToCompany})` : ""}<span className="block text-[12px] text-muted-foreground">since {t(r.loan.issuedAt)}{r.loan.dueBackAt ? ` · due ${t(r.loan.dueBackAt)}` : ""}</span></span> : "—") },
            { h: "", className: "text-right", c: (r) => r.loan ? (
              <Button size="sm" variant="outline" onClick={() => act(async () => { await api(`/api/assets/${r.id}`, { method: "PATCH", body: JSON.stringify({ action: "return" }) }); refresh(); }, `${r.label} returned`)}>Mark returned</Button>
            ) : r.active ? (
              <span className="flex justify-end gap-1">
                <Button size="sm" variant="outline" onClick={() => setIssue({ asset: r, issuedTo: "", company: "", due: "" })}>Issue</Button>
                <Button size="sm" variant="ghost" onClick={() => act(async () => { await api(`/api/assets/${r.id}`, { method: "PATCH", body: JSON.stringify({ action: "edit", active: false }) }); refresh(); }, "Retired")}>Retire</Button>
              </span>
            ) : null },
          ]}
        />
      )}

      {tab === "loans" && (
        <DataTable<Loan>
          loading={a.isLoading} error={a.isError} onRetry={() => a.refetch()} rows={a.data?.loans ?? []} empty="Nothing issued in the last 30 days." pageSize={25}
          cols={[
            { h: "Item", c: (r) => <span className="font-medium">{r.label}</span> },
            { h: "Location", c: (r) => r.siteName },
            { h: "Issued to", c: (r) => `${r.issuedTo}${r.issuedToCompany ? ` (${r.issuedToCompany})` : ""}` },
            { h: "Issued", c: (r) => <span className="num">{t(r.issuedAt)}<span className="block text-[12px] text-muted-foreground">by {r.issuedBy}</span></span> },
            { h: "Due back", c: (r) => <span className="num">{t(r.dueBackAt)}</span> },
            { h: "Returned", c: (r) => <span className="num">{r.returnedAt ? <>{t(r.returnedAt)}<span className="block text-[12px] text-muted-foreground">by {r.returnedBy}</span></> : "Out"}</span> },
          ]}
        />
      )}

      <Dialog open={Boolean(newItem)} onOpenChange={(o) => { if (!o) setNewItem(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add a key or item</DialogTitle></DialogHeader>
          {newItem && (
            <div className="space-y-3">
              <div className="space-y-1.5"><Label htmlFor="a-site">Location</Label>
                <Select id="a-site" value={newItem.siteId} onChange={(e) => setNewItem({ ...newItem, siteId: e.target.value })}>{sites.map((s) => <option key={s.siteId} value={s.siteId}>{s.name}</option>)}</Select>
              </div>
              <div className="space-y-1.5"><Label htmlFor="a-kind">Type</Label>
                <Select id="a-kind" value={newItem.kind} onChange={(e) => setNewItem({ ...newItem, kind: e.target.value as AssetKind })}>{ASSET_KINDS.map((k) => <option key={k} value={k}>{ASSET_LABEL[k]}</option>)}</Select>
              </div>
              <div className="space-y-1.5"><Label htmlFor="a-label">Name</Label><Input id="a-label" placeholder="e.g. Loading dock master key" value={newItem.label} onChange={(e) => setNewItem({ ...newItem, label: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="a-id">Number or tag (optional)</Label><Input id="a-id" placeholder="e.g. K-14" value={newItem.identifier} onChange={(e) => setNewItem({ ...newItem, identifier: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewItem(null)}>Cancel</Button>
            <Button onClick={async () => { if (newItem && await act(async () => { await api(`/api/assets`, { method: "POST", body: JSON.stringify(newItem) }); refresh(); }, "Item added")) setNewItem(null); }}>Add</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(issue)} onOpenChange={(o) => { if (!o) setIssue(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Issue {issue?.asset.label}</DialogTitle></DialogHeader>
          {issue && (
            <div className="space-y-3">
              <div className="space-y-1.5"><Label htmlFor="i-to">Issued to</Label><Input id="i-to" value={issue.issuedTo} onChange={(e) => setIssue({ ...issue, issuedTo: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="i-co">Company (optional)</Label><Input id="i-co" value={issue.company} onChange={(e) => setIssue({ ...issue, company: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="i-due">Due back (optional, default 12 hours)</Label><DateTimeInput id="i-due" aria-label="Due back" value={issue.due} onChange={(v) => setIssue({ ...issue, due: v })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setIssue(null)}>Cancel</Button>
            <Button onClick={async () => { if (issue && await act(async () => { await api(`/api/assets/${issue.asset.id}`, { method: "PATCH", body: JSON.stringify({ action: "issue", issuedTo: issue.issuedTo, issuedToCompany: issue.company || null, dueBackAt: issue.due ? new Date(issue.due).toISOString() : null }) }); refresh(); }, "Issued")) setIssue(null); }}>Issue</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
