"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, RefreshCw, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/fetcher";
import { Pill, useAct, type Tone } from "@/components/ops/kit";

interface Lic { id: string; state: string; licenceNumber: string | null; status: string; registerStatus: string | null; holderName: string | null; expiresAt: string | null; conditions: string | null; source: string | null; evidence: string | null; checkedAt: string | null; checkedBy: string | null }
interface Resp { licences: Lic[]; registers: Record<string, string>; abn: { abn: string | null; status: string | null; entityName: string | null; checkedAt: string | null } }
interface SubLite { id: string; name: string; abn: string | null; labourHireLicences: { state: string; status: string; expiresAt: string | null }[]; abnStatus?: string | null }

const STATUS: Record<string, [string, Tone]> = {
  ACTIVE: ["Licensed", "green"], EXPIRED: ["Expired", "red"], SUSPENDED: ["Suspended", "red"], CANCELLED: ["Cancelled", "red"], REFUSED: ["Refused", "red"],
  NOT_FOUND: ["Not on register", "red"], MANUAL_REQUIRED: ["Check on register", "amber"], UNCHECKED: ["Not checked", "grey"], ERROR: ["Check failed", "amber"],
};
const dmy = (iso: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");
const AUTO = new Set(["VIC", "QLD"]);

export function LabourHireCell({ sub, onOpen }: { sub: SubLite; onOpen: () => void }) {
  const lics = sub.labourHireLicences;
  const bad = lics.find((l) => ["EXPIRED", "SUSPENDED", "CANCELLED", "REFUSED", "NOT_FOUND"].includes(l.status));
  const todo = lics.find((l) => l.status !== "ACTIVE");
  const soon = lics.find((l) => l.status === "ACTIVE" && l.expiresAt && +new Date(l.expiresAt) - Date.now() < 30 * 86_400_000);
  const [label, tone]: [string, Tone] = !lics.length ? ["Add licence", "grey"] : bad ? [`${bad.state}: ${STATUS[bad.status][0].toLowerCase()}`, "red"] : todo ? [`${todo.state}: ${STATUS[todo.status][0].toLowerCase()}`, "amber"] : soon ? [`${soon.state}: expires ${dmy(soon.expiresAt)}`, "amber"] : [`Licensed · ${lics.map((l) => l.state).join(", ")}`, "green"];
  return <button onClick={onOpen} className="text-left" title="Labour hire licences"><Pill tone={tone}>{label}</Pill></button>;
}

export function LabourHireDialog({ sub, onClose, onChanged }: { sub: SubLite | null; onClose: () => void; onChanged: () => void }) {
  const act = useAct();
  const qc = useQueryClient();
  const key = ["labour-hire", sub?.id];
  const { data } = useQuery<Resp>({ queryKey: key, queryFn: () => api(`/api/subcontractors/${sub!.id}/labour-hire`), enabled: Boolean(sub) });
  const [state, setState] = React.useState("VIC");
  const [num, setNum] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [recording, setRecording] = React.useState<Lic | null>(null);
  React.useEffect(() => { setNum(""); setRecording(null); }, [sub?.id]);
  if (!sub) return null;
  const done = async () => { await qc.invalidateQueries({ queryKey: key }); onChanged(); };
  const post = async (body: Record<string, unknown>, ok: string, id: string) => {
    setBusy(id);
    const r = await act(() => api(`/api/subcontractors/${sub.id}/labour-hire`, { method: "POST", body: JSON.stringify(body) }), ok);
    setBusy(null);
    if (r) await done();
    return r;
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Labour hire licences · {sub.name}</DialogTitle>
          <DialogDescription>Victorian and Queensland licences are checked against the official registers now and every week. South Australia and the ACT have no automated lookup: open the register and record what it shows.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5 text-[13px]">
          <span className="text-muted-foreground">ABN</span>
          <span className="num">{sub.abn ?? "Not recorded"}</span>
          {data?.abn.status && <Pill tone={data.abn.status === "Active" ? "green" : "red"}>{data.abn.status}</Pill>}
          {data?.abn.entityName && <span className="text-muted-foreground">{data.abn.entityName}</span>}
          <Button size="sm" variant="outline" className="ml-auto" disabled={!sub.abn || busy === "abn"} onClick={async () => {
            setBusy("abn");
            await act(async () => { const r = await api<{ message: string; ok?: boolean }>(`/api/subcontractors/${sub.id}/abn`, { method: "POST" }); if (!r.ok) throw new Error(r.message); }, "ABN checked");
            setBusy(null); await done();
          }}>Check ABN</Button>
        </div>

        <div className="divide-y rounded-lg border">
          {(data?.licences ?? []).length === 0 && <p className="px-4 py-5 text-center text-[13px] text-muted-foreground">No labour hire licence recorded. Add one for each state they supply workers in.</p>}
          {(data?.licences ?? []).map((l) => (
            <div key={l.id} className="space-y-1 px-4 py-3 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-10 font-medium">{l.state}</span>
                <span className="num">{l.licenceNumber ?? "No number"}</span>
                <Pill tone={STATUS[l.status]?.[1] ?? "grey"}>{STATUS[l.status]?.[0] ?? l.status}</Pill>
                {l.expiresAt && <span className="text-muted-foreground">expires {dmy(l.expiresAt)}</span>}
                <span className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" asChild><a href={data!.registers[l.state]} target="_blank" rel="noreferrer"><ExternalLink /> Register</a></Button>
                  {AUTO.has(l.state)
                    ? <Button size="sm" variant="outline" disabled={busy === l.id} onClick={() => post({ action: "check", licenceId: l.id }, "Checked against the register", l.id)}><RefreshCw className={busy === l.id ? "animate-spin" : ""} /> Check now</Button>
                    : <Button size="sm" variant="outline" onClick={() => setRecording(l)}>Record check</Button>}
                  <Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label={`Remove ${l.state} licence`} onClick={() => post({ action: "remove", licenceId: l.id }, "Licence removed", l.id)}><Trash2 /></Button>
                </span>
              </div>
              {l.holderName && <div className="text-muted-foreground">Holder: {l.holderName}{l.registerStatus ? ` · register says "${l.registerStatus}"` : ""}{l.conditions ? ` · ${l.conditions}` : ""}</div>}
              {l.evidence && <div className="text-[12px] text-muted-foreground">{l.checkedAt ? `${new Date(l.checkedAt).toLocaleString("en-AU")} · ${l.checkedBy ?? ""} · ` : ""}{l.evidence}</div>}
            </div>
          ))}
        </div>

        {recording ? (
          <RecordForm lic={recording} onCancel={() => setRecording(null)} onSave={async (body) => { if (await post({ action: "record", licenceId: recording.id, ...body }, "Check recorded", recording.id)) setRecording(null); }} />
        ) : (
          <form className="grid grid-cols-[6rem_1fr_auto] items-end gap-2" onSubmit={async (e) => { e.preventDefault(); if (await post({ action: "save", state, licenceNumber: num || undefined }, AUTO.has(state) ? "Saved and checked" : "Saved", "new")) setNum(""); }}>
            <div className="space-y-1.5"><Label htmlFor="lh-state">State</Label><Select id="lh-state" value={state} onChange={(e) => setState(e.target.value)}><option>VIC</option><option>QLD</option><option>SA</option><option>ACT</option></Select></div>
            <div className="space-y-1.5"><Label htmlFor="lh-num">Licence number</Label><Input id="lh-num" value={num} onChange={(e) => setNum(e.target.value)} placeholder={state === "VIC" ? "VICLHL01163 (or leave blank to search by ABN)" : state === "QLD" ? "LHL-02181-X7P0X" : "As shown on the licence"} /></div>
            <Button type="submit" disabled={busy === "new"}>{busy === "new" ? "Checking…" : AUTO.has(state) ? "Add and check" : "Add"}</Button>
          </form>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RecordForm({ lic, onCancel, onSave }: { lic: Lic; onCancel: () => void; onSave: (b: { status: string; expiresAt?: string; evidence: string }) => void }) {
  const [status, setStatus] = React.useState("ACTIVE");
  const [exp, setExp] = React.useState("");
  const [evidence, setEvidence] = React.useState("");
  return (
    <form className="space-y-3 rounded-lg border p-3" onSubmit={(e) => { e.preventDefault(); onSave({ status, expiresAt: exp || undefined, evidence }); }}>
      <div className="text-cardtitle">Record what the {lic.state} register shows</div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5"><Label htmlFor="rc-s">Status on the register</Label><Select id="rc-s" value={status} onChange={(e) => setStatus(e.target.value)}><option value="ACTIVE">Licensed</option><option value="EXPIRED">Expired</option><option value="SUSPENDED">Suspended</option><option value="CANCELLED">Cancelled</option><option value="NOT_FOUND">Not on the register</option></Select></div>
        <div className="space-y-1.5"><Label htmlFor="rc-e">Expiry date</Label><Input id="rc-e" type="date" value={exp} onChange={(e) => setExp(e.target.value)} /></div>
      </div>
      <div className="space-y-1.5"><Label htmlFor="rc-ev">What you saw</Label><Textarea id="rc-ev" rows={2} required minLength={5} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Licence LH1234 listed for ACME SECURITY PTY LTD, status current, searched by ABN" /></div>
      <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={onCancel}>Cancel</Button><Button type="submit">Record check</Button></div>
    </form>
  );
}
