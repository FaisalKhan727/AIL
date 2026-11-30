"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/states";
import { MultiPick, Tabs } from "@/components/ops/kit";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import type { Contacts } from "@/components/messaging/types";

type Mode = "DIRECT" | "GROUP" | "SITE" | "ANNOUNCEMENT";

/** Start a conversation. Admins get every kind; staff can only message people directly. */
export function NewConversationDialog({ open, onOpenChange, viewer, initialMode = "DIRECT", onCreated }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  viewer: "ADMIN" | "GUARD";
  initialMode?: Mode;
  onCreated: (id: string) => void;
}) {
  const { toast } = useToast();
  const contacts = useQuery<Contacts>({ queryKey: ["msg-contacts"], queryFn: () => api(`/api/messaging/contacts`), enabled: open });
  const [mode, setMode] = React.useState<Mode>(initialMode);
  const [search, setSearch] = React.useState("");
  const [person, setPerson] = React.useState<string>("");
  const [members, setMembers] = React.useState<Set<string>>(new Set());
  const [title, setTitle] = React.useState("");
  const [siteId, setSiteId] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (open) { setMode(initialMode); setSearch(""); setPerson(""); setMembers(new Set()); setTitle(""); setSiteId(""); } }, [open, initialMode]);

  const people = (contacts.data?.people ?? []).filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()));
  const keyOf = (p: { type: string; id: string }) => `${p.type}:${p.id}`;
  const fromKey = (k: string) => { const [type, ...rest] = k.split(":"); return { type: type as "ADMIN" | "GUARD", id: rest.join(":") }; };

  async function create() {
    let payload: unknown;
    if (mode === "DIRECT") { if (!person) return; payload = { kind: "DIRECT", with: fromKey(person) }; }
    else if (mode === "GROUP") { if (!title.trim() || !members.size) return; payload = { kind: "GROUP", title: title.trim(), members: [...members].map(fromKey) }; }
    else if (mode === "SITE") { if (!siteId) return; payload = { kind: "SITE", siteId }; }
    else payload = { kind: "ANNOUNCEMENT", title: title.trim() || undefined, siteId: siteId || null };
    setBusy(true);
    try {
      const r = await api<{ id: string }>(`/api/messaging/conversations`, { method: "POST", body: JSON.stringify(payload) });
      onOpenChange(false);
      onCreated(r.id);
    } catch (e) {
      toast({ title: "Couldn't start the conversation", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  const ready = mode === "DIRECT" ? Boolean(person) : mode === "GROUP" ? Boolean(title.trim() && members.size) : mode === "SITE" ? Boolean(siteId) : true;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "ANNOUNCEMENT" ? "New announcement channel" : "New message"}</DialogTitle>
          <DialogDescription>
            {viewer === "GUARD"
              ? contacts.data && !contacts.data.staffDirectMessages ? "You can message the office." : "Message the office or a colleague."
              : "Message a person, a group, everyone at a site, or post announcements."}
          </DialogDescription>
        </DialogHeader>
        {viewer === "ADMIN" && (
          <Tabs<Mode>
            tabs={[{ key: "DIRECT", label: "Person" }, { key: "GROUP", label: "Group" }, { key: "SITE", label: "Site" }, { key: "ANNOUNCEMENT", label: "Announcements" }]}
            value={mode}
            onChange={setMode}
          />
        )}
        {contacts.isLoading ? <Skeleton rows={3} /> : (
          <div className="space-y-3">
            {mode === "DIRECT" && (
              <>
                <Input placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search people" />
                <ul className="max-h-64 overflow-y-auto rounded-md border" data-testid="contact-list">
                  {people.map((p) => (
                    <li key={keyOf(p)}>
                      <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[14px] hover:bg-muted/50">
                        <input type="radio" name="person" checked={person === keyOf(p)} onChange={() => setPerson(keyOf(p))} />
                        <span className="flex-1 truncate">{p.name}</span>
                        <span className="text-[12px] text-muted-foreground">{p.note}</span>
                      </label>
                    </li>
                  ))}
                  {!people.length && <li className="px-3 py-3 text-[13px] text-muted-foreground">No one matches.</li>}
                </ul>
              </>
            )}
            {mode === "GROUP" && (
              <>
                <div className="space-y-1"><Label htmlFor="g-title">Group name</Label><Input id="g-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Night supervisors" /></div>
                <MultiPick label="People" options={(contacts.data?.people ?? []).map((p) => ({ id: keyOf(p), name: p.name, note: p.note }))} value={members} onChange={setMembers} />
              </>
            )}
            {(mode === "SITE" || mode === "ANNOUNCEMENT") && (
              <>
                {mode === "ANNOUNCEMENT" && (
                  <div className="space-y-1"><Label htmlFor="a-title">Channel name</Label><Input id="a-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="Announcements" /></div>
                )}
                <div className="space-y-1">
                  <Label htmlFor="c-site">{mode === "SITE" ? "Site" : "Audience"}</Label>
                  <Select id="c-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                    <option value="">{mode === "SITE" ? "Choose a site" : "All staff"}</option>
                    {(contacts.data?.sites ?? []).map((s) => <option key={s.id} value={s.id}>{mode === "SITE" ? s.name : `Staff rostered at ${s.name}`}</option>)}
                  </Select>
                  <p className="text-[12px] text-muted-foreground">
                    {mode === "SITE" ? "Everyone rostered at the site in the last or next 14 days, and the office. Membership updates with the roster." : "Only the office posts. Staff can be asked to acknowledge each announcement."}
                  </p>
                </div>
              </>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={create} disabled={!ready || busy} data-testid="create-conversation">{busy ? "Starting…" : mode === "DIRECT" ? "Message" : "Create"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
