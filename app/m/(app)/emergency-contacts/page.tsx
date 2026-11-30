"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";

interface Contact { name: string; relationship: string; phone: string; email: string }

export default function MyEmergencyContacts() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<{ contacts: { name: string; relationship: string | null; phone: string; email: string | null }[] }>({ queryKey: ["m-emergency"], queryFn: () => api(`/api/m/emergency-contacts`) });
  const [rows, setRows] = React.useState<Contact[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (data) setRows(data.contacts.length ? data.contacts.map((c) => ({ name: c.name, relationship: c.relationship ?? "", phone: c.phone, email: c.email ?? "" })) : [{ name: "", relationship: "", phone: "", email: "" }]);
  }, [data]);

  const upd = (i: number, k: keyof Contact, v: string) => setRows((r) => r!.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/m/emergency-contacts`, { method: "PUT", body: JSON.stringify({ contacts: rows!.filter((r) => r.name.trim() || r.phone.trim()) }) });
      toast({ title: "Saved", variant: "success" });
      qc.invalidateQueries({ queryKey: ["m-emergency"] });
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Link href="/m/profile" className="inline-flex items-center gap-1 text-sm text-muted-foreground"><ChevronLeft className="h-4 w-4" /> Profile</Link>
      <h1 className="font-display text-2xl font-bold">Emergency contacts</h1>
      <p className="text-sm text-muted-foreground">Who the office should call if you&apos;re hurt or unwell at work. Up to five people.</p>
      {!rows ? <p className="text-muted-foreground">Loading…</p> : (
        <form onSubmit={save} className="space-y-3">
          {rows.map((r, i) => (
            <fieldset key={i} className="space-y-2 rounded-lg border bg-card p-4">
              <div className="flex items-center justify-between"><legend className="eyebrow">Contact {i + 1}</legend>
                {rows.length > 1 && <Button type="button" variant="ghost" size="sm" aria-label="Remove contact" className="text-red-700" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>}
              </div>
              <div className="space-y-1"><Label htmlFor={`ec-name-${i}`}>Name</Label><Input id={`ec-name-${i}`} value={r.name} onChange={(e) => upd(i, "name", e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor={`ec-rel-${i}`}>Relationship</Label><Input id={`ec-rel-${i}`} placeholder="e.g. Partner, parent" value={r.relationship} onChange={(e) => upd(i, "relationship", e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor={`ec-phone-${i}`}>Phone</Label><Input id={`ec-phone-${i}`} type="tel" inputMode="tel" value={r.phone} onChange={(e) => upd(i, "phone", e.target.value)} /></div>
            </fieldset>
          ))}
          {rows.length < 5 && <Button type="button" variant="outline" className="h-11 w-full" onClick={() => setRows([...rows, { name: "", relationship: "", phone: "", email: "" }])}><Plus className="h-4 w-4" /> Add another</Button>}
          <Button type="submit" className="h-11 w-full" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </form>
      )}
    </div>
  );
}
