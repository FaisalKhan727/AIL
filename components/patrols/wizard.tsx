"use client";
// Create or edit a patrol in four steps: details and schedule, sites and
// sub-sites, checkpoints and route order, review.
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, Check, GripVertical, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeInput } from "@/components/ui/time-input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/states";
import { Pill, useAct } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { money } from "@/lib/ops";
import { scheduleLabel } from "@/lib/patrol/schedule";
import { MethodIcon, SiteSetup, siteKey } from "@/components/patrols/setup";
import { DAY_LABELS, METHOD_LABEL, type Checkpoint, type Run, type SiteDetail, type SiteSummary } from "@/components/patrols/types";

const STEPS = ["Details", "Sites and sub-sites", "Checkpoints and route", "Review"] as const;

interface Details {
  code: string; name: string; clientId: string; vehicleId: string; rate: string; active: boolean;
  toursPerDay: string; windowStart: string; windowEnd: string; days: number[]; randomise: boolean; enforceOrder: boolean; defaultGuardId: string;
}
interface Item { checkpointId: string; minDwellMins: string }

const blank: Details = { code: "", name: "", clientId: "", vehicleId: "", rate: "0", active: true, toursPerDay: "0", windowStart: "22:00", windowEnd: "06:00", days: [0, 1, 2, 3, 4, 5, 6], randomise: false, enforceOrder: false, defaultGuardId: "" };

function Field({ label, htmlFor, children, hint, className }: { label: string; htmlFor?: string; children: React.ReactNode; hint?: string; className?: string }) {
  return (
    <div className={cn("space-y-1", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function PatrolWizard({ runId }: { runId?: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const act = useAct();
  const [step, setStep] = React.useState(0);
  const [d, setD] = React.useState<Details>(blank);
  const [siteIds, setSiteIds] = React.useState<string[]>([]);
  const [route, setRoute] = React.useState<Item[]>([]);
  const [routeSeeded, setRouteSeeded] = React.useState(Boolean(runId));
  const [loaded, setLoaded] = React.useState(!runId);
  const [saving, setSaving] = React.useState(false);
  const [newSite, setNewSite] = React.useState<{ name: string; address: string } | null>(null);
  const [drag, setDrag] = React.useState<number | null>(null);

  const run = useQuery<Run>({ queryKey: ["patrol-run", runId], queryFn: () => api(`/api/patrol-runs/${runId}`), enabled: Boolean(runId) });
  const sites = useQuery<SiteSummary[]>({ queryKey: ["patrol-sites"], queryFn: () => api("/api/patrol-sites") });
  const clients = useQuery<{ id: string; name: string }[]>({ queryKey: ["clients"], queryFn: () => api("/api/clients") });
  const vehicles = useQuery<{ id: string; code: string; rego: string }[]>({ queryKey: ["vehicles"], queryFn: () => api("/api/vehicles") });
  const guards = useQuery<{ id: string; firstName: string; lastName: string; active: boolean }[]>({ queryKey: ["guards-lite"], queryFn: () => api("/api/guards") });
  const details = useQueries({ queries: siteIds.map((id) => ({ queryKey: siteKey(id), queryFn: () => api<SiteDetail>(`/api/patrol-sites/${id}`) })) });
  const siteDetails = details.map((q) => q.data).filter((x): x is SiteDetail => Boolean(x));
  const cpById = new Map(siteDetails.flatMap((s) => s.checkpoints.map((c) => [c.id, { ...c, siteName: s.name, zoneName: s.zones.find((z) => z.id === c.zoneId)?.name ?? null }] as const)));

  React.useEffect(() => {
    const r = run.data;
    if (!r || loaded) return;
    setD({
      code: r.code, name: r.name, clientId: r.clientId ?? "", vehicleId: r.vehicleId ?? "", rate: String(r.rate), active: r.active,
      toursPerDay: String(r.toursPerDay), windowStart: r.windowStart ?? "", windowEnd: r.windowEnd ?? "", days: r.days, randomise: r.randomise, enforceOrder: r.enforceOrder, defaultGuardId: r.defaultGuardId ?? "",
    });
    const fromRoute = Array.from(new Set(r.routeItems.map((i) => i.checkpoint.siteId).filter((x): x is string => Boolean(x))));
    setSiteIds(r.sites.length ? r.sites.map((s) => s.siteId) : fromRoute);
    setRoute(r.routeItems.map((i) => ({ checkpointId: i.checkpointId, minDwellMins: i.minDwellMins == null ? "" : String(i.minDwellMins) })));
    setLoaded(true);
  }, [run.data, loaded]);

  // Entering the route step for a new patrol: start with every active checkpoint, in site and sub-site order.
  React.useEffect(() => {
    if (step !== 2 || routeSeeded || siteDetails.length !== siteIds.length) return;
    const all = siteIds.flatMap((sid) => {
      const s = siteDetails.find((x) => x.id === sid)!;
      const zoneOrder = new Map(s.zones.map((z, i) => [z.id, i]));
      return s.checkpoints.filter((c) => c.active).sort((a, b) => (zoneOrder.get(a.zoneId ?? "") ?? 999) - (zoneOrder.get(b.zoneId ?? "") ?? 999) || a.position - b.position).map((c) => c.id);
    });
    setRoute(all.map((checkpointId) => ({ checkpointId, minDwellMins: "" })));
    setRouteSeeded(true);
  }, [step, routeSeeded, siteDetails, siteIds]);

  const set = <K extends keyof Details>(k: K, v: Details[K]) => setD((x) => ({ ...x, [k]: v }));
  const inRoute = new Set(route.map((r) => r.checkpointId));
  const toggle = (c: Checkpoint) => setRoute((r) => (inRoute.has(c.id) ? r.filter((x) => x.checkpointId !== c.id) : [...r, { checkpointId: c.id, minDwellMins: "" }]));
  const move = (i: number, j: number) => setRoute((r) => { if (j < 0 || j >= r.length || i === j) return r; const n = [...r]; const [x] = n.splice(i, 1); n.splice(j, 0, x); return n; });

  const stepError = (s: number): string | null => {
    if (s === 0) {
      if (!d.code.trim() || !d.name.trim()) return "Give the patrol a number and a name.";
      if (!(Number(d.rate) >= 0)) return "Enter the rate per completed patrol.";
      if (Number(d.toursPerDay) > 0 && d.days.length === 0) return "Pick at least one day, or set tours per day to 0.";
    }
    if (s === 1 && siteIds.length === 0) return "Choose at least one site.";
    if (s === 2 && route.length === 0) return "Add at least one checkpoint to the route.";
    return null;
  };
  const go = (s: number) => {
    for (let i = 0; i < s; i++) {
      const e = stepError(i);
      if (e) { setStep(i); return act(async () => { throw new Error(e); }); }
    }
    setStep(s);
  };

  async function save() {
    for (let i = 0; i < 3; i++) if (stepError(i)) return go(3);
    setSaving(true);
    const body = {
      code: d.code.trim(), name: d.name.trim(), clientId: d.clientId || null, vehicleId: d.vehicleId || null, rate: Number(d.rate), active: d.active,
      toursPerDay: Number(d.toursPerDay) || 0, windowStart: d.windowStart || null, windowEnd: d.windowEnd || null, days: d.days, randomise: d.randomise, enforceOrder: d.enforceOrder,
      defaultGuardId: d.defaultGuardId || null, siteIds, route: route.filter((r) => cpById.has(r.checkpointId)).map((r) => ({ checkpointId: r.checkpointId, minDwellMins: r.minDwellMins === "" ? null : Number(r.minDwellMins) })),
    };
    const ok = await act(() => api(runId ? `/api/patrol-runs/${runId}` : "/api/patrol-runs", { method: runId ? "PATCH" : "POST", body: JSON.stringify(body) }), runId ? "Patrol saved" : "Patrol created");
    setSaving(false);
    if (ok) {
      qc.invalidateQueries({ queryKey: ["patrol-runs"] });
      qc.invalidateQueries({ queryKey: ["patrol-jobs"] });
      router.push("/patrols?tab=runs");
    }
  }

  async function createSite() {
    if (!newSite?.name.trim() || !newSite.address.trim()) return;
    let created: { id: string } | null = null;
    const ok = await act(async () => { created = await api<{ id: string }>("/api/sites", { method: "POST", body: JSON.stringify({ name: newSite.name.trim(), address: newSite.address.trim(), clientId: d.clientId || undefined }) }); }, "Site created");
    if (ok && created) {
      await qc.invalidateQueries({ queryKey: ["patrol-sites"] });
      setSiteIds((s) => [...s, created!.id]);
      setNewSite(null);
    }
  }

  if (runId && (!loaded || run.isLoading)) return <Skeleton rows={6} />;
  const clientSites = (sites.data ?? []).filter((s) => s.active || siteIds.includes(s.id));

  return (
    <div className="space-y-4">
      <Link href="/patrols?tab=runs" className="flex w-fit items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" /> Patrols</Link>
      <div>
        <h1 className="text-title">{runId ? `Edit patrol ${run.data?.code ?? ""}` : "New patrol"}</h1>
        <p className="mt-1 text-[14px] text-muted-foreground">Sites, sub-sites and checkpoints the guard scans, in route order, and when tours happen.</p>
      </div>
      <ol className="flex flex-wrap gap-1.5" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button type="button" onClick={() => go(i)} className={cn("flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px]", i === step ? "border-primary bg-primary/[0.07] text-primary" : "text-muted-foreground hover:text-foreground")} aria-current={i === step ? "step" : undefined}>
              <span className="num grid h-4 w-4 place-items-center rounded-full bg-muted text-[10px]">{i < step ? <Check className="h-2.5 w-2.5" /> : i + 1}</span>{s}
            </button>
          </li>
        ))}
      </ol>

      <section className="rounded-lg border bg-card p-4">
        {step === 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Patrol number" htmlFor="code"><Input id="code" value={d.code} onChange={(e) => set("code", e.target.value)} placeholder="P01" maxLength={12} /></Field>
            <Field label="Rate per completed patrol ($)" htmlFor="rate"><Input id="rate" type="number" step="0.01" min="0" value={d.rate} onChange={(e) => set("rate", e.target.value)} /></Field>
            <Field label="Name" htmlFor="name" className="sm:col-span-2"><Input id="name" value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="Westgate industrial night patrol" /></Field>
            <Field label="Billed to" htmlFor="client">
              <Select id="client" value={d.clientId} onChange={(e) => set("clientId", e.target.value)}>
                <option value="">No client (not invoiced)</option>
                {(clients.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Vehicle" htmlFor="vehicle" hint="Vehicle patrols start with a vehicle check.">
              <Select id="vehicle" value={d.vehicleId} onChange={(e) => set("vehicleId", e.target.value)}>
                <option value="">On foot</option>
                {(vehicles.data ?? []).map((v) => <option key={v.id} value={v.id}>{v.code} · {v.rego}</option>)}
              </Select>
            </Field>
            <div className="sm:col-span-2 mt-1 border-t pt-3 text-[13px] font-medium">Schedule</div>
            <Field label="Tours per day" htmlFor="tours" hint="0 means you schedule each patrol by hand.">
              <Input id="tours" type="number" min="0" max="24" value={d.toursPerDay} onChange={(e) => set("toursPerDay", e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Window from" htmlFor="ws"><TimeInput id="ws" required value={d.windowStart} onChange={(v) => set("windowStart", v)} /></Field>
              <Field label="to" htmlFor="we"><TimeInput id="we" required value={d.windowEnd} after={d.windowStart} onChange={(v) => set("windowEnd", v)} /></Field>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label>Days</Label>
              <div className="flex flex-wrap gap-1.5">
                {DAY_LABELS.map((l, i) => (
                  <button key={l} type="button" aria-pressed={d.days.includes(i)} onClick={() => set("days", d.days.includes(i) ? d.days.filter((x) => x !== i) : [...d.days, i].sort())}
                    className={cn("rounded-md border px-2.5 py-1 text-[13px]", d.days.includes(i) ? "border-primary bg-primary/[0.07] text-primary" : "text-muted-foreground")}>{l}</button>
                ))}
              </div>
            </div>
            <Field label="Default guard" htmlFor="guard" hint="Scheduled tours are assigned to this guard. You can change each one.">
              <Select id="guard" value={d.defaultGuardId} onChange={(e) => set("defaultGuardId", e.target.value)}>
                <option value="">Unassigned</option>
                {(guards.data ?? []).filter((g) => g.active || g.id === d.defaultGuardId).map((g) => <option key={g.id} value={g.id}>{g.firstName} {g.lastName}</option>)}
              </Select>
            </Field>
            <div className="space-y-2 self-end text-[13px]">
              <label className="flex items-center gap-2"><input type="checkbox" checked={d.enforceOrder} onChange={(e) => set("enforceOrder", e.target.checked)} /> Checkpoints in route order (others are flagged)</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={d.randomise} onChange={(e) => set("randomise", e.target.checked)} /> Shuffle the order for each tour</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={d.active} onChange={(e) => set("active", e.target.checked)} /> Active</label>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium">Sites on this patrol <span className="num text-muted-foreground">({siteIds.length})</span></span>
                <Button type="button" size="sm" variant="outline" onClick={() => setNewSite({ name: "", address: "" })}><Plus className="h-3.5 w-3.5" /> New site</Button>
              </div>
              {newSite && (
                <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_1.5fr_auto]">
                  <Input aria-label="Site name" placeholder="Site name" value={newSite.name} onChange={(e) => setNewSite({ ...newSite, name: e.target.value })} />
                  <Input aria-label="Site address" placeholder="Address" value={newSite.address} onChange={(e) => setNewSite({ ...newSite, address: e.target.value })} />
                  <div className="flex gap-1"><Button type="button" size="sm" onClick={createSite}>Create</Button><Button type="button" size="sm" variant="ghost" onClick={() => setNewSite(null)}>Cancel</Button></div>
                </div>
              )}
              <div className="max-h-56 overflow-y-auto rounded-md border p-1">
                {clientSites.length === 0 && <p className="p-2 text-[13px] text-muted-foreground">No sites yet. Create one above.</p>}
                {clientSites.map((s) => (
                  <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-[13px] hover:bg-muted/50">
                    <input type="checkbox" checked={siteIds.includes(s.id)} onChange={(e) => setSiteIds((x) => (e.target.checked ? [...x, s.id] : x.filter((y) => y !== s.id)))} />
                    <span className="flex-1 truncate">{s.name} <span className="text-muted-foreground">· {s.address}</span></span>
                    {d.clientId && s.clientId === d.clientId && <Pill tone="blue">Client&apos;s site</Pill>}
                    <span className="num text-xs text-muted-foreground">{s._count.zones} sub-sites · {s._count.checkpoints} checkpoints</span>
                  </label>
                ))}
              </div>
            </div>
            {siteIds.map((id) => {
              const s = sites.data?.find((x) => x.id === id);
              return (
                <div key={id} className="rounded-lg border p-3">
                  <div className="mb-2 font-medium">{s?.name ?? "Site"}</div>
                  <SiteSetup siteId={id} show="zones" />
                </div>
              );
            })}
          </div>
        )}

        {step === 2 && (
          <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
            <div className="space-y-3">
              <p className="text-[13px] text-muted-foreground">Add checkpoints at each site, then tick which ones this patrol scans.</p>
              {siteIds.map((id) => {
                const s = siteDetails.find((x) => x.id === id);
                return (
                  <div key={id} className="rounded-lg border p-3">
                    <div className="mb-2 font-medium">{s?.name ?? "Site"}</div>
                    <SiteSetup siteId={id} show="checkpoints" onCheckpointAdded={(c) => c.active && setRoute((r) => [...r, { checkpointId: c.id, minDwellMins: "" }])} />
                    {s && s.checkpoints.length > 0 && (
                      <div className="mt-2 space-y-1">
                        <div className="text-xs text-muted-foreground">On this patrol</div>
                        {s.checkpoints.filter((c) => c.active).map((c) => (
                          <label key={c.id} className="flex items-center gap-2 text-[13px]">
                            <input type="checkbox" checked={inRoute.has(c.id)} onChange={() => toggle(c)} aria-label={`Include ${c.name}`} /> {c.name}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between">
                <span className="text-[13px] font-medium">Route <span className="num text-muted-foreground">({route.length})</span></span>
                <span className="text-xs text-muted-foreground">{d.randomise ? "Shuffled for each tour" : d.enforceOrder ? "Scanned in this order" : "Suggested order"}</span>
              </div>
              {route.length === 0 && <p className="rounded-md border border-dashed px-3 py-6 text-center text-[13px] text-muted-foreground">Tick checkpoints to add them to the route.</p>}
              <ol className="divide-y rounded-md border" data-testid="route-list">
                {route.map((r, i) => {
                  const c = cpById.get(r.checkpointId);
                  return (
                    <li key={r.checkpointId} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }}
                      className={cn("grid grid-cols-[1rem_1.25rem_1fr_auto] items-center gap-2 px-2 py-1.5 text-[13px]", drag === i && "opacity-50")}>
                      <GripVertical className="h-3.5 w-3.5 cursor-grab text-muted-foreground" aria-hidden />
                      <span className="num text-xs text-muted-foreground">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 truncate">{c && <MethodIcon method={c.method} />} {c?.name ?? "Checkpoint (loading)"}</span>
                        <span className="block truncate text-xs text-muted-foreground">{c ? `${c.siteName}${c.zoneName ? ` · ${c.zoneName}` : ""}` : ""}</span>
                      </span>
                      <span className="flex items-center gap-0.5">
                        <Input aria-label={`Minimum stay at ${c?.name ?? "checkpoint"} (minutes)`} title="Minimum stay (minutes)" className="h-7 w-14 px-1.5 text-xs" inputMode="numeric" placeholder="min" value={r.minDwellMins} onChange={(e) => setRoute((x) => x.map((y, j) => (j === i ? { ...y, minDwellMins: e.target.value.replace(/\D/g, "") } : y)))} />
                        <Button type="button" size="sm" variant="ghost" className="h-7 px-1" aria-label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                        <Button type="button" size="sm" variant="ghost" className="h-7 px-1" aria-label="Move down" disabled={i === route.length - 1} onClick={() => move(i, i + 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                        <Button type="button" size="sm" variant="ghost" className="h-7 px-1 text-destructive" aria-label="Remove from route" onClick={() => setRoute((x) => x.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></Button>
                      </span>
                    </li>
                  );
                })}
              </ol>
              <p className="text-xs text-muted-foreground">Drag or use the arrows to reorder. &ldquo;min&rdquo; is the minimum stay at a checkpoint before the next scan; shorter stays are flagged.</p>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3 text-[13px]" data-testid="patrol-review">
            <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[10rem_1fr]">
              <dt className="text-muted-foreground">Patrol</dt><dd><span className="font-mono">{d.code}</span> {d.name} {!d.active && <Pill tone="grey">Inactive</Pill>}</dd>
              <dt className="text-muted-foreground">Billed to</dt><dd>{clients.data?.find((c) => c.id === d.clientId)?.name ?? "No client"} · {money(Number(d.rate) || 0)} per completed patrol</dd>
              <dt className="text-muted-foreground">Vehicle</dt><dd>{vehicles.data?.find((v) => v.id === d.vehicleId)?.code ?? "On foot"}</dd>
              <dt className="text-muted-foreground">Schedule</dt><dd>{scheduleLabel({ toursPerDay: Number(d.toursPerDay) || 0, windowStart: d.windowStart || null, windowEnd: d.windowEnd || null, days: d.days })}</dd>
              <dt className="text-muted-foreground">Order</dt><dd>{d.randomise ? "Shuffled for each tour" : d.enforceOrder ? "Route order, others flagged" : "Any order"}</dd>
              <dt className="text-muted-foreground">Sites</dt><dd>{siteDetails.map((s) => `${s.name} (${s.zones.length} sub-sites)`).join(", ") || "—"}</dd>
            </dl>
            <div>
              <div className="mb-1 font-medium">{route.length} checkpoints</div>
              <ol className="divide-y rounded-md border">
                {route.map((r, i) => {
                  const c = cpById.get(r.checkpointId);
                  return (
                    <li key={r.checkpointId} className="flex items-center gap-2 px-3 py-1.5">
                      <span className="num w-5 text-xs text-muted-foreground">{i + 1}</span>
                      <span className="flex-1">{c?.name}<span className="text-muted-foreground"> · {c?.siteName}{c?.zoneName ? ` · ${c.zoneName}` : ""}</span></span>
                      <span className="text-xs text-muted-foreground">{c ? METHOD_LABEL[c.method] : ""}{c?.method === "NFC" && !c.nfcUid ? " (no tag yet)" : ""}</span>
                    </li>
                  );
                })}
              </ol>
            </div>
            {route.some((r) => { const c = cpById.get(r.checkpointId); return c?.method === "NFC" && !c.nfcUid; }) && (
              <p className="rounded-md border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs">Some NFC checkpoints have no tag registered yet. Guards can scan their QR label until a tag is registered.</p>
            )}
          </div>
        )}
      </section>

      <div className="flex items-center justify-between">
        <Button type="button" variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Button>
        {step < 3 ? <Button type="button" onClick={() => go(step + 1)}>Next</Button> : <Button type="button" disabled={saving} onClick={save}>{saving ? "Saving…" : runId ? "Save patrol" : "Create patrol"}</Button>}
      </div>
    </div>
  );
}
