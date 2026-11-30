"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";

interface Doc { id: string; categoryLabel: string; title: string; expiryDate: string | null; requiresAcknowledgement: boolean; acknowledgedAt: string | null; acknowledgedName: string | null; createdAt: string }

const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

function Acknowledge({ doc, onDone }: { doc: Doc; onDone: () => void }) {
  const { toast } = useToast();
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [opened, setOpened] = React.useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/m/documents/${doc.id}/acknowledge`, { method: "POST", body: JSON.stringify({ name }) });
      toast({ title: "Acknowledged", description: "The office can see you've read it.", variant: "success" });
      onDone();
    } catch (err) {
      toast({ title: "Couldn't acknowledge", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="mt-3 space-y-2 border-t pt-3">
      {!opened && <p className="text-xs text-muted-foreground">Open and read the document first.</p>}
      <Label htmlFor={`ack-${doc.id}`} className="text-xs">Type your full name to confirm you&apos;ve read and understood it</Label>
      <Input id={`ack-${doc.id}`} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} onFocus={() => setOpened(true)} required />
      <Button type="submit" className="h-11 w-full" disabled={busy || !name.trim()}>{busy ? "Saving…" : "I acknowledge"}</Button>
    </form>
  );
}

export default function MyDocuments() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<{ documents: Doc[] }>({ queryKey: ["m-documents"], queryFn: () => api(`/api/m/documents`) });
  const docs = data?.documents ?? [];
  return (
    <div className="space-y-4">
      <Link href="/m/profile" className="inline-flex items-center gap-1 text-sm text-muted-foreground"><ChevronLeft className="h-4 w-4" /> Profile</Link>
      <h1 className="font-display text-2xl font-bold">My documents</h1>
      {isLoading && <p className="text-muted-foreground">Loading…</p>}
      {!isLoading && docs.length === 0 && <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Nothing shared with you yet. Contracts and policies from the office appear here.</p>}
      <ul className="space-y-3">
        {docs.map((d) => (
          <li key={d.id} className="rounded-lg border bg-card p-4" data-testid="my-document">
            <div className="flex items-start gap-3">
              <FileText className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{d.title}</div>
                <div className="text-xs text-muted-foreground">{d.categoryLabel} · shared {day(d.createdAt)}{d.expiryDate ? ` · expires ${day(d.expiryDate)}` : ""}</div>
              </div>
            </div>
            <a className="mt-3 flex h-11 items-center justify-center rounded-md border text-sm font-medium" href={`/api/m/documents/${d.id}/file`} target="_blank" rel="noreferrer">Open document</a>
            {d.requiresAcknowledgement && (d.acknowledgedAt
              ? <p className="mt-3 border-t pt-3 text-xs text-success">Acknowledged by {d.acknowledgedName} on {new Date(d.acknowledgedAt).toLocaleString("en-AU")}</p>
              : <Acknowledge doc={d} onDone={() => qc.invalidateQueries({ queryKey: ["m-documents"] })} />)}
          </li>
        ))}
      </ul>
    </div>
  );
}
