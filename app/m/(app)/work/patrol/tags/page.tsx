"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Nfc } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { formatNfcUid, normaliseNfcUid } from "@/lib/patrol/tokens";
import { NfcHelp, useNfc } from "@/components/guard-app/patrol-scanners";

interface Cp { id: string; name: string; method: string; zoneName: string | null; hasTag: boolean }

// Supervisors register NFC tags on site: pick the checkpoint, hold the phone
// to the tag (Chrome on Android), or type the tag's ID.
export default function RegisterTags() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [siteId, setSiteId] = React.useState("");
  const [cpId, setCpId] = React.useState<string | null>(null);
  const [manual, setManual] = React.useState("");
  const sites = useQuery<{ sites: { id: string; name: string; _count: { checkpoints: number } }[] }>({ queryKey: ["m-tag-sites"], queryFn: () => api("/api/m/patrol/tags"), retry: false });
  const cps = useQuery<{ checkpoints: Cp[] }>({ queryKey: ["m-tag-cps", siteId], queryFn: () => api(`/api/m/patrol/tags?siteId=${siteId}`), enabled: Boolean(siteId) });

  const register = React.useCallback(async (uid: string) => {
    if (!cpId) return;
    try {
      await api("/api/m/patrol/tags", { method: "POST", body: JSON.stringify({ checkpointId: cpId, uid }) });
      toast({ title: "Tag registered", description: formatNfcUid(normaliseNfcUid(uid) ?? uid), variant: "success" });
      setManual("");
      qc.invalidateQueries({ queryKey: ["m-tag-cps", siteId] });
      setCpId(null);
    } catch (e) {
      toast({ title: "Not registered", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }, [cpId, siteId, qc, toast]);
  const nfc = useNfc((uid) => register(uid));
  const stopNfc = nfc.stop;
  React.useEffect(() => { if (!cpId) stopNfc(); }, [cpId, stopNfc]);

  if (sites.isError) return <p className="text-sm text-muted-foreground">Only supervisors can register tags.</p>;
  const cp = cps.data?.checkpoints.find((c) => c.id === cpId);
  return (
    <div className="space-y-4">
      <Link href="/m/work" className="flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Tasks</Link>
      <div>
        <h1 className="font-display text-xl font-bold">Register NFC tags</h1>
        <p className="text-sm text-muted-foreground">Choose a checkpoint, then hold the phone against its tag.</p>
      </div>
      <NfcHelp state={nfc.state} />
      <Select aria-label="Site" value={siteId} onChange={(e) => { setSiteId(e.target.value); setCpId(null); }}>
        <option value="">Choose a site</option>
        {(sites.data?.sites ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({s._count.checkpoints})</option>)}
      </Select>
      {siteId && (
        <ul className="divide-y rounded-lg border bg-card">
          {(cps.data?.checkpoints ?? []).map((c) => (
            <li key={c.id}>
              <button type="button" className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm" onClick={() => setCpId(c.id === cpId ? null : c.id)} aria-pressed={c.id === cpId}>
                <span className="min-w-0 flex-1"><span className="font-medium">{c.name}</span>{c.zoneName && <span className="block text-xs text-muted-foreground">{c.zoneName}</span>}</span>
                {c.hasTag ? <span className="flex items-center gap-1 text-xs text-success"><Check className="h-3.5 w-3.5" /> Tag</span> : <span className="text-xs text-muted-foreground">No tag</span>}
              </button>
              {c.id === cpId && (
                <div className="space-y-2 border-t bg-muted/30 p-3">
                  <Button className="h-11 w-full" disabled={nfc.state === "unsupported"} onClick={() => (nfc.state === "listening" ? nfc.stop() : nfc.start())}>
                    <Nfc className="h-4 w-4" /> {nfc.state === "listening" ? `Hold the phone to ${cp?.name}'s tag…` : c.hasTag ? "Replace the tag" : "Read the tag"}
                  </Button>
                  <div className="flex gap-2">
                    <Input aria-label="Tag ID" className="font-mono" placeholder="Or type the ID: 04:A2:3B…" value={manual} onChange={(e) => setManual(e.target.value)} />
                    <Button variant="outline" disabled={!normaliseNfcUid(manual)} onClick={() => register(manual)}>Save</Button>
                  </div>
                </div>
              )}
            </li>
          ))}
          {cps.data && cps.data.checkpoints.length === 0 && <li className="px-3 py-3 text-sm text-muted-foreground">No checkpoints at this site.</li>}
        </ul>
      )}
    </div>
  );
}
