"use client";
// Sub-sites (zones) and checkpoints at one site: used by the patrol wizard
// and the site's checkpoint page.
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, KeyRound, LocateFixed, Nfc, Pencil, Plus, QrCode, MapPin, Hand, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/states";
import { Pill, useAct } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { formatNfcUid } from "@/lib/patrol/tokens";
import { METHOD_LABEL, type Checkpoint, type SiteDetail, type Zone } from "@/components/patrols/types";

export const siteKey = (id: string) => ["patrol-site", id];

export function useSite(id: string | null) {
  return useQuery<SiteDetail>({ queryKey: siteKey(id ?? ""), queryFn: () => api(`/api/patrol-sites/${id}`), enabled: Boolean(id) });
}

export function MethodIcon({ method, className = "h-3.5 w-3.5" }: { method: string; className?: string }) {
  if (method === "NFC") return <Nfc className={className} aria-hidden />;
  if (method === "QR") return <QrCode className={className} aria-hidden />;
  if (method === "GPS") return <MapPin className={className} aria-hidden />;
  return <Hand className={className} aria-hidden />;
}

function here(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: Number(p.coords.latitude.toFixed(6)), lng: Number(p.coords.longitude.toFixed(6)) }), () => resolve(null), { enableHighAccuracy: true, timeout: 8000 });
  });
}

type Form = Record<string, string | boolean>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const numOrNull = (v: string | boolean | undefined) => (v === "" || v === undefined ? null : Number(v));

function Coords({ form, set }: { form: Form; set: (k: string, v: string) => void }) {
  return (
    <div className="grid grid-cols-[1fr_1fr_6rem] gap-2">
      <div className="space-y-1"><Label htmlFor="lat">Latitude</Label><Input id="lat" inputMode="decimal" placeholder="-37.8136" value={str(form.latitude)} onChange={(e) => set("latitude", e.target.value)} /></div>
      <div className="space-y-1"><Label htmlFor="lng">Longitude</Label><Input id="lng" inputMode="decimal" placeholder="144.9631" value={str(form.longitude)} onChange={(e) => set("longitude", e.target.value)} /></div>
      <div className="space-y-1"><Label htmlFor="rad">Radius (m)</Label><Input id="rad" inputMode="numeric" placeholder="50" value={str(form.radiusM)} onChange={(e) => set("radiusM", e.target.value)} /></div>
      <Button type="button" variant="ghost" size="sm" className="col-span-3 justify-self-start px-2 text-xs" onClick={async () => { const p = await here(); if (p) { set("latitude", String(p.lat)); set("longitude", String(p.lng)); } }}>
        <LocateFixed className="h-3.5 w-3.5" /> Use my location
      </Button>
    </div>
  );
}

export function ZoneDialog({ open, onOpenChange, siteId, zone, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; siteId: string; zone?: Zone; onSaved: () => void }) {
  const act = useAct();
  const [form, setForm] = React.useState<Form>({});
  const [saving, setSaving] = React.useState(false);
  const set = (k: string, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  React.useEffect(() => {
    if (!open) return;
    setForm({ name: zone?.name ?? "", description: str(zone?.description), instructions: str(zone?.instructions), accessNotes: "", latitude: str(zone?.latitude), longitude: str(zone?.longitude), radiusM: str(zone?.radiusM) });
    // Gate codes aren't in lists; fetch them for editing.
    if (zone?.hasAccessNotes) api<Zone>(`/api/patrol-zones/${zone.id}`).then((z) => set("accessNotes", str(z.accessNotes))).catch(() => {});
  }, [open, zone]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const body = { siteId, name: form.name, description: form.description, instructions: form.instructions, accessNotes: form.accessNotes, latitude: numOrNull(form.latitude), longitude: numOrNull(form.longitude), radiusM: numOrNull(form.radiusM) };
    const ok = await act(() => api(zone ? `/api/patrol-zones/${zone.id}` : "/api/patrol-zones", { method: zone ? "PATCH" : "POST", body: JSON.stringify(body) }), zone ? "Sub-site saved" : "Sub-site added");
    setSaving(false);
    if (ok) { onSaved(); onOpenChange(false); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:!max-w-lg">
        <DialogHeader>
          <DialogTitle>{zone ? `Edit ${zone.name}` : "New sub-site"}</DialogTitle>
          <DialogDescription>An area of the site, such as a building, car park level or loading dock.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-3">
          <div className="space-y-1"><Label htmlFor="zn">Name</Label><Input id="zn" required value={str(form.name)} onChange={(e) => set("name", e.target.value)} placeholder="Building A" /></div>
          <div className="space-y-1"><Label htmlFor="zd">Description</Label><Input id="zd" value={str(form.description)} onChange={(e) => set("description", e.target.value)} placeholder="Three-storey office block, north side" /></div>
          <div className="space-y-1"><Label htmlFor="zi">Instructions for guards</Label><Textarea id="zi" rows={2} value={str(form.instructions)} onChange={(e) => set("instructions", e.target.value)} placeholder="Check every external door is locked" /></div>
          <div className="space-y-1">
            <Label htmlFor="za">Access notes</Label>
            <Textarea id="za" rows={2} value={str(form.accessNotes)} onChange={(e) => set("accessNotes", e.target.value)} placeholder="Gate code, key safe, alarm code" autoComplete="off" />
            <p className="flex items-center gap-1 text-xs text-muted-foreground"><KeyRound className="h-3 w-3" /> Shown only to the guard on a patrol under way. Hidden in lists.</p>
          </div>
          <Coords form={form} set={set} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CheckpointDialog({ open, onOpenChange, siteId, zones, checkpoint, defaultZoneId, onSaved }: {
  open: boolean; onOpenChange: (v: boolean) => void; siteId: string; zones: Zone[]; checkpoint?: Checkpoint; defaultZoneId?: string | null; onSaved: (c: Checkpoint) => void;
}) {
  const act = useAct();
  const [form, setForm] = React.useState<Form>({});
  const [saving, setSaving] = React.useState(false);
  const set = (k: string, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  React.useEffect(() => {
    if (!open) return;
    const c = checkpoint;
    setForm({
      name: c?.name ?? "", zoneId: c ? str(c.zoneId) : str(defaultZoneId), method: c?.method ?? "QR", nfcUid: c?.nfcUid ? formatNfcUid(c.nfcUid) : "",
      latitude: str(c?.latitude), longitude: str(c?.longitude), radiusM: str(c?.radiusM), instructions: str(c?.instructions),
      requirePhoto: c?.requirePhoto ?? false, requireNote: c?.requireNote ?? false, active: c?.active ?? true,
    });
  }, [open, checkpoint, defaultZoneId]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const body = {
      siteId, zoneId: form.zoneId || null, name: form.name, method: form.method, nfcUid: form.nfcUid || null, instructions: form.instructions,
      latitude: numOrNull(form.latitude), longitude: numOrNull(form.longitude), radiusM: numOrNull(form.radiusM),
      requirePhoto: Boolean(form.requirePhoto), requireNote: Boolean(form.requireNote), active: Boolean(form.active),
    };
    let saved: Checkpoint | null = null;
    const ok = await act(async () => { saved = await api<Checkpoint>(checkpoint ? `/api/checkpoints/${checkpoint.id}` : "/api/checkpoints", { method: checkpoint ? "PATCH" : "POST", body: JSON.stringify(body) }); }, checkpoint ? "Checkpoint saved" : "Checkpoint added");
    setSaving(false);
    if (ok && saved) { onSaved(saved); onOpenChange(false); }
  }

  const m = String(form.method ?? "QR");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:!max-w-lg">
        <DialogHeader>
          <DialogTitle>{checkpoint ? `Edit ${checkpoint.name}` : "New checkpoint"}</DialogTitle>
          <DialogDescription>Every checkpoint gets a QR label. NFC tags and GPS points are optional extras.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-3">
          <div className="space-y-1"><Label htmlFor="cn">Name</Label><Input id="cn" required value={str(form.name)} onChange={(e) => set("name", e.target.value)} placeholder="Roller door 3" /></div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="cz">Sub-site</Label>
              <Select id="cz" value={str(form.zoneId)} onChange={(e) => set("zoneId", e.target.value)}>
                <option value="">Whole site</option>
                {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="cm">Check by</Label>
              <Select id="cm" value={m} onChange={(e) => set("method", e.target.value)}>
                <option value="QR">QR code</option>
                <option value="NFC">NFC tag</option>
                <option value="GPS">GPS location</option>
                <option value="MANUAL">Manual check-in</option>
              </Select>
            </div>
          </div>
          {(m === "NFC" || form.nfcUid) && (
            <div className="space-y-1">
              <Label htmlFor="cu">NFC tag ID</Label>
              <Input id="cu" className="font-mono" value={str(form.nfcUid)} onChange={(e) => set("nfcUid", e.target.value)} placeholder="04:A2:3B:4C:5D:6E:80" autoComplete="off" />
              <p className="text-xs text-muted-foreground">Type the tag&apos;s serial number, or register it by tapping the tag with a supervisor&apos;s Android phone (staff app, Tasks, Register NFC tags).</p>
            </div>
          )}
          <Coords form={form} set={set} />
          {m === "GPS" && !form.latitude && <p className="text-xs text-warning">A GPS checkpoint needs a location (its own, its sub-site&apos;s or the site&apos;s).</p>}
          <div className="space-y-1"><Label htmlFor="ci">Instructions</Label><Textarea id="ci" rows={2} value={str(form.instructions)} onChange={(e) => set("instructions", e.target.value)} placeholder="Check the door is locked and the alarm panel is armed" /></div>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={Boolean(form.requirePhoto)} onChange={(e) => set("requirePhoto", e.target.checked)} /> Photo required</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={Boolean(form.requireNote)} onChange={(e) => set("requireNote", e.target.checked)} /> Note required</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={Boolean(form.active)} onChange={(e) => set("active", e.target.checked)} /> Active</label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A site's sub-sites, each with its checkpoints. `show` picks what the
 * wizard step needs; the site page shows both.
 */
export function SiteSetup({ siteId, show = "both", onCheckpointAdded }: { siteId: string; show?: "zones" | "checkpoints" | "both"; onCheckpointAdded?: (c: Checkpoint) => void }) {
  const qc = useQueryClient();
  const act = useAct();
  const site = useSite(siteId);
  const [zoneEdit, setZoneEdit] = React.useState<{ open: boolean; zone?: Zone }>({ open: false });
  const [cpEdit, setCpEdit] = React.useState<{ open: boolean; checkpoint?: Checkpoint; zoneId?: string | null }>({ open: false });
  const refresh = () => qc.invalidateQueries({ queryKey: siteKey(siteId) });

  if (site.isLoading) return <Skeleton rows={3} />;
  if (!site.data) return <p className="text-sm text-muted-foreground">This site couldn&apos;t be loaded.</p>;
  const s = site.data;
  const zones = s.zones;
  const moveZone = async (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= zones.length) return;
    await act(async () => {
      await api(`/api/patrol-zones/${zones[i].id}`, { method: "PATCH", body: JSON.stringify({ position: j }) });
      await api(`/api/patrol-zones/${zones[j].id}`, { method: "PATCH", body: JSON.stringify({ position: i }) });
    });
    refresh();
  };
  const groups: { zone: Zone | null; cps: Checkpoint[] }[] = [
    ...zones.map((z) => ({ zone: z, cps: s.checkpoints.filter((c) => c.zoneId === z.id) })),
    { zone: null, cps: s.checkpoints.filter((c) => !c.zoneId) },
  ];

  return (
    <div className="space-y-3" data-testid={`site-setup-${siteId}`}>
      {show !== "checkpoints" && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium">Sub-sites</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setZoneEdit({ open: true })}><Plus className="h-3.5 w-3.5" /> Add sub-site</Button>
          </div>
          {zones.length === 0 && <p className="rounded-md border border-dashed px-3 py-2 text-[13px] text-muted-foreground">No sub-sites. Add areas such as &ldquo;Building A&rdquo; or &ldquo;Car park level 2&rdquo;, or put checkpoints on the whole site.</p>}
          <ul className="divide-y rounded-md border">
            {zones.map((z, i) => (
              <li key={z.id} className="flex items-start gap-2 px-3 py-2 text-[13px]">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{z.name}{!z.active && <Pill tone="grey" className="ml-2">Inactive</Pill>}</div>
                  {z.description && <div className="text-xs text-muted-foreground">{z.description}</div>}
                  <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    {z.hasAccessNotes && <span className="flex items-center gap-1"><KeyRound className="h-3 w-3" /> Access notes {z.accessNotes}</span>}
                    {z.latitude != null && <span className="num">{z.latitude.toFixed(5)}, {z.longitude?.toFixed(5)}{z.radiusM ? ` · ${z.radiusM} m` : ""}</span>}
                    <span>{s.checkpoints.filter((c) => c.zoneId === z.id).length} checkpoints</span>
                  </div>
                </div>
                <div className="flex shrink-0">
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-1.5" aria-label={`Move ${z.name} up`} disabled={i === 0} onClick={() => moveZone(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-1.5" aria-label={`Move ${z.name} down`} disabled={i === zones.length - 1} onClick={() => moveZone(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-1.5" aria-label={`Edit ${z.name}`} onClick={() => setZoneEdit({ open: true, zone: z })}><Pencil className="h-3.5 w-3.5" /></Button>
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-1.5 text-destructive" aria-label={`Delete ${z.name}`} onClick={async () => {
                    if (!confirm(`Delete sub-site ${z.name}? Its checkpoints stay at the site.`)) return;
                    if (await act(() => api(`/api/patrol-zones/${z.id}`, { method: "DELETE" }), "Sub-site deleted")) refresh();
                  }}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {show !== "zones" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium">Checkpoints <span className="num text-muted-foreground">({s.checkpoints.length})</span></span>
            <Button type="button" size="sm" variant="outline" onClick={() => setCpEdit({ open: true, zoneId: zones[0]?.id ?? null })}><Plus className="h-3.5 w-3.5" /> Add checkpoint</Button>
          </div>
          {groups.filter((g) => g.zone || g.cps.length).map((g) => (
            <div key={g.zone?.id ?? "site"} className="rounded-md border">
              <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5 text-xs">
                <span className="font-medium">{g.zone?.name ?? "Whole site"}</span>
                {g.zone && <button type="button" className="text-primary hover:underline" onClick={() => setCpEdit({ open: true, zoneId: g.zone!.id })}>Add here</button>}
              </div>
              {g.cps.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">No checkpoints yet.</p> : (
                <ul className="divide-y">
                  {g.cps.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 px-3 py-1.5 text-[13px]" data-testid="checkpoint-row">
                      <MethodIcon method={c.method} />
                      <span className="min-w-0 flex-1 truncate">{c.name}{!c.active && <Pill tone="grey" className="ml-2">Off</Pill>}</span>
                      <span className="hidden text-xs text-muted-foreground sm:inline">{METHOD_LABEL[c.method]}</span>
                      {c.nfcUid ? <Pill tone="green">Tag registered</Pill> : c.method === "NFC" ? <Pill tone="amber">No tag yet</Pill> : null}
                      {c.requirePhoto && <Pill tone="grey">Photo</Pill>}
                      <Button type="button" size="sm" variant="ghost" className="h-7 px-1.5" aria-label={`Edit ${c.name}`} onClick={() => setCpEdit({ open: true, checkpoint: c })}><Pencil className="h-3.5 w-3.5" /></Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      <ZoneDialog open={zoneEdit.open} onOpenChange={(v) => setZoneEdit((x) => ({ ...x, open: v }))} siteId={siteId} zone={zoneEdit.zone} onSaved={refresh} />
      <CheckpointDialog
        open={cpEdit.open} onOpenChange={(v) => setCpEdit((x) => ({ ...x, open: v }))} siteId={siteId} zones={zones} checkpoint={cpEdit.checkpoint} defaultZoneId={cpEdit.zoneId}
        onSaved={(c) => { refresh(); if (!cpEdit.checkpoint) onCheckpointAdded?.(c); }}
      />
    </div>
  );
}
