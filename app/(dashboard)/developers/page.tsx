"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { Pill, auDate } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { SCOPE_LABELS, type Scope } from "@/lib/platform/scopes";

interface ApiKeyRow { id: string; name: string; prefix: string; scopes: string[]; createdByName: string | null; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; expiresAt: string | null }
interface Endpoint { id: string; url: string; description: string | null; events: string[]; active: boolean; createdAt: string }
interface Delivery { id: string; event: string; status: string; attempts: number; lastStatus: number | null; lastError: string | null; createdAt: string; deliveredAt: string | null; nextAttemptAt: string }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-AU", { dateStyle: "short", timeStyle: "short" }) : "Never");

function Secret({ title, value, note, onClose }: { title: string; value: string | null; note: string; onClose: () => void }) {
  return (
    <Dialog open={Boolean(value)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{note}</DialogDescription></DialogHeader>
        <code className="block break-all rounded-md border bg-muted px-3 py-2 font-mono text-[13px]" data-testid="one-time-secret">{value}</code>
        <DialogFooter>
          <Button variant="outline" onClick={() => value && navigator.clipboard?.writeText(value)}>Copy</Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ApiKeys() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<{ keys: ApiKeyRow[]; scopes: Scope[] }>({ queryKey: ["dev-keys"], queryFn: () => api("/api/developers/keys") });
  const [name, setName] = React.useState("");
  const [scopes, setScopes] = React.useState<Set<string>>(new Set(["shifts:read"]));
  const [expires, setExpires] = React.useState("");
  const [shown, setShown] = React.useState<string | null>(null);

  async function create() {
    try {
      const r = await api<{ key: string }>("/api/developers/keys", { method: "POST", body: JSON.stringify({ name, scopes: Array.from(scopes), expiresInDays: expires ? Number(expires) : null }) });
      setShown(r.key); setName("");
      qc.invalidateQueries({ queryKey: ["dev-keys"] });
    } catch (e) { toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" }); }
  }
  async function revoke(k: ApiKeyRow) {
    if (!window.confirm(`Revoke ${k.name}? Anything using it stops working straight away.`)) return;
    try {
      await api(`/api/developers/keys/${k.id}`, { method: "DELETE" });
      toast({ title: "Key revoked", variant: "success" });
      qc.invalidateQueries({ queryKey: ["dev-keys"] });
    } catch (e) { toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" }); }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>API keys</CardTitle>
        <CardDescription>For your own systems and integrations to use the Vigilo API. Give each key only the permissions it needs. See docs/public-api.md for the endpoints.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isError ? <ErrorState onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton rows={2} /> : (q.data?.keys.length ?? 0) === 0 ? (
          <EmptyState title="No API keys yet" />
        ) : (
          <ul className="divide-y rounded-md border">
            {q.data!.keys.map((k) => (
              <li key={k.id} className="flex flex-col gap-2 px-3 py-2.5 text-[13px] sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{k.name}</span>
                    <code className="text-[12px] text-muted-foreground">vg_live_{k.prefix}_…</code>
                    {k.revokedAt ? <Pill tone="grey">Revoked</Pill> : k.expiresAt && new Date(k.expiresAt) < new Date() ? <Pill tone="amber">Expired</Pill> : <Pill tone="green">Active</Pill>}
                  </div>
                  <div className="mt-0.5 text-muted-foreground">{k.scopes.join(", ")}</div>
                  <div className="mt-0.5 text-[12px] text-muted-foreground">Created {auDate(k.createdAt)}{k.createdByName ? ` by ${k.createdByName}` : ""} · last used {when(k.lastUsedAt)}{k.expiresAt ? ` · expires ${auDate(k.expiresAt)}` : ""}</div>
                </div>
                {!k.revokedAt && <Button size="sm" variant="ghost" className="self-start text-destructive sm:self-center" onClick={() => revoke(k)}>Revoke</Button>}
              </li>
            ))}
          </ul>
        )}
        <div className="space-y-3 border-t pt-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
            <div className="space-y-1"><Label htmlFor="key-name">Name</Label><Input id="key-name" placeholder="e.g. Payroll sync" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div className="space-y-1">
              <Label htmlFor="key-exp">Expires</Label>
              <Select id="key-exp" value={expires} onChange={(e) => setExpires(e.target.value)}>
                <option value="">Never</option><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In a year</option>
              </Select>
            </div>
          </div>
          <fieldset className="grid gap-1.5 sm:grid-cols-2">
            <legend className="mb-1 text-[13px] font-medium">Permissions</legend>
            {(q.data?.scopes ?? (Object.keys(SCOPE_LABELS) as Scope[])).map((s) => (
              <label key={s} className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={scopes.has(s)} onChange={(e) => setScopes((cur) => { const n = new Set(cur); if (e.target.checked) n.add(s); else n.delete(s); return n; })} />
                <span>{SCOPE_LABELS[s]} <code className="text-[12px] text-muted-foreground">{s}</code></span>
              </label>
            ))}
          </fieldset>
          <Button onClick={create} disabled={!name.trim() || scopes.size === 0}>Create key</Button>
        </div>
        <Secret title="Your new API key" value={shown} note="Copy it now and store it in your integration's secrets. It won't be shown again." onClose={() => setShown(null)} />
      </CardContent>
    </Card>
  );
}

function Deliveries({ endpointId }: { endpointId: string }) {
  const q = useQuery<{ deliveries: Delivery[] }>({ queryKey: ["dev-deliveries", endpointId], queryFn: () => api(`/api/developers/webhooks/${endpointId}`), refetchInterval: 10_000 });
  if (q.isLoading) return <p className="text-[12px] text-muted-foreground">Loading deliveries…</p>;
  const rows = q.data?.deliveries ?? [];
  if (!rows.length) return <p className="text-[12px] text-muted-foreground">No deliveries yet.</p>;
  return (
    <ul className="divide-y rounded-md border text-[12px]">
      {rows.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2.5 py-1.5">
          <Pill tone={d.status === "SUCCEEDED" ? "green" : d.status === "FAILED" ? "red" : "amber"}>{d.status === "SUCCEEDED" ? "Delivered" : d.status === "FAILED" ? "Failed" : "Retrying"}</Pill>
          <code>{d.event}</code>
          <span className="text-muted-foreground">{when(d.createdAt)}</span>
          <span className="text-muted-foreground">{d.attempts} attempt{d.attempts === 1 ? "" : "s"}{d.lastStatus ? ` · HTTP ${d.lastStatus}` : ""}</span>
          {d.status === "PENDING" && d.attempts > 0 && <span className="text-muted-foreground">next {when(d.nextAttemptAt)}</span>}
          {d.lastError && d.status !== "SUCCEEDED" && <span className="w-full break-all text-destructive">{d.lastError}</span>}
        </li>
      ))}
    </ul>
  );
}

function Webhooks() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<{ endpoints: Endpoint[]; events: string[] }>({ queryKey: ["dev-hooks"], queryFn: () => api("/api/developers/webhooks") });
  const [url, setUrl] = React.useState("");
  const [events, setEvents] = React.useState<Set<string>>(new Set(["shift.created"]));
  const [secret, setSecret] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["dev-hooks"] });
  const fail = (e: unknown) => toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });

  async function create() {
    try {
      const r = await api<{ secret: string }>("/api/developers/webhooks", { method: "POST", body: JSON.stringify({ url, events: Array.from(events) }) });
      setSecret(r.secret); setUrl(""); refresh();
    } catch (e) { fail(e); }
  }
  async function patch(ep: Endpoint, body: Partial<Endpoint>) {
    try { await api(`/api/developers/webhooks/${ep.id}`, { method: "PATCH", body: JSON.stringify(body) }); refresh(); } catch (e) { fail(e); }
  }
  async function remove(ep: Endpoint) {
    if (!window.confirm(`Remove the endpoint ${ep.url}?`)) return;
    try { await api(`/api/developers/webhooks/${ep.id}`, { method: "DELETE" }); refresh(); } catch (e) { fail(e); }
  }
  async function test(ep: Endpoint) {
    try {
      const r = await api<{ ok: boolean; httpStatus: number | null; error: string | null }>(`/api/developers/webhooks/${ep.id}/test`, { method: "POST" });
      toast({ title: r.ok ? "Test event delivered" : "Test event failed", description: r.ok ? `HTTP ${r.httpStatus}` : r.error ?? undefined, variant: r.ok ? "success" : "error" });
      setOpen(ep.id);
      qc.invalidateQueries({ queryKey: ["dev-deliveries", ep.id] });
    } catch (e) { fail(e); }
  }

  const all = q.data?.events ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Webhooks</CardTitle>
        <CardDescription>Vigilo posts a signed JSON event to your URL when something happens. Check the Vigilo-Signature header with the endpoint&apos;s secret. Failed deliveries are retried for about 3 hours.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isError ? <ErrorState onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton rows={2} /> : (q.data?.endpoints.length ?? 0) === 0 ? (
          <EmptyState title="No webhook endpoints yet" />
        ) : (
          <ul className="space-y-3">
            {q.data!.endpoints.map((ep) => (
              <li key={ep.id} className="space-y-2 rounded-md border p-3 text-[13px]">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2"><span className="break-all font-mono">{ep.url}</span>{ep.active ? <Pill tone="green">On</Pill> : <Pill tone="grey">Off</Pill>}</div>
                    <div className="mt-0.5 text-muted-foreground">{ep.events.join(", ")}</div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="outline" onClick={() => test(ep)} disabled={!ep.active}>Send test</Button>
                    <Button size="sm" variant="ghost" onClick={() => setOpen(open === ep.id ? null : ep.id)}>{open === ep.id ? "Hide deliveries" : "Deliveries"}</Button>
                    <Button size="sm" variant="ghost" onClick={() => patch(ep, { active: !ep.active })}>{ep.active ? "Turn off" : "Turn on"}</Button>
                    <Button size="sm" variant="ghost" className="text-destructive" onClick={() => remove(ep)}>Remove</Button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {all.map((ev) => (
                    <label key={ev} className="flex items-center gap-1.5 text-[12px]">
                      <input type="checkbox" checked={ep.events.includes(ev)} onChange={(e) => { const next = e.target.checked ? [...ep.events, ev] : ep.events.filter((x) => x !== ev); if (next.length) void patch(ep, { events: next }); }} />
                      <code>{ev}</code>
                    </label>
                  ))}
                </div>
                {open === ep.id && <Deliveries endpointId={ep.id} />}
              </li>
            ))}
          </ul>
        )}
        <div className="space-y-3 border-t pt-4">
          <div className="space-y-1"><Label htmlFor="hook-url">Endpoint URL</Label><Input id="hook-url" placeholder="https://example.com/hooks/vigilo" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5">
            <legend className="mb-1 text-[13px] font-medium">Events</legend>
            {all.map((ev) => (
              <label key={ev} className="flex items-center gap-1.5 text-[13px]">
                <input type="checkbox" checked={events.has(ev)} onChange={(e) => setEvents((cur) => { const n = new Set(cur); if (e.target.checked) n.add(ev); else n.delete(ev); return n; })} />
                <code>{ev}</code>
              </label>
            ))}
          </fieldset>
          <Button onClick={create} disabled={!url.trim() || events.size === 0}>Add endpoint</Button>
        </div>
        <Secret title="Signing secret" value={secret} note="Use this to verify the Vigilo-Signature header on each event. It won't be shown again." onClose={() => setSecret(null)} />
      </CardContent>
    </Card>
  );
}

export default function DevelopersPage() {
  const { data: session } = useSession();
  if (session && session.user?.role !== "OWNER") {
    return (
      <>
        <PageHeader title="Developers" />
        <EmptyState title="Only owners can manage API keys and webhooks" />
      </>
    );
  }
  return (
    <>
      <PageHeader title="Developers" description="API keys and webhooks for connecting Vigilo to your other systems." />
      <div className="grid gap-4">
        <ApiKeys />
        <Webhooks />
      </div>
    </>
  );
}
