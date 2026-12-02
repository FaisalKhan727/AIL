"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/fetcher";
import { Pill, useAct } from "@/components/ops/kit";
import { PORTAL_SECTIONS, type PortalSection } from "@/lib/client-timesheets";

interface U { id: string; email: string; name: string; disabledAt: string | null; lastLoginAt: string | null }

/** Who at a client can sign in to the client portal. */
export function ClientPortalAccessDialog({ client: cl, onClose }: { client: { id: string; name: string } | null; onClose: () => void }) {
  const act = useAct();
  const qc = useQueryClient();
  const key = ["client-users", cl?.id];
  const { data: users = [] } = useQuery<U[]>({ queryKey: key, queryFn: () => api(`/api/clients/${cl!.id}/users`), enabled: Boolean(cl) });
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [secret, setSecret] = React.useState<{ email: string; password: string } | null>(null);
  React.useEffect(() => { setName(""); setEmail(""); setSecret(null); }, [cl?.id]);
  if (!cl) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const login = typeof window !== "undefined" ? `${window.location.origin}/login` : "/login";

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Client portal access · {cl.name}</DialogTitle>
          <DialogDescription>People here can sign in at {login} to see {cl.name}&apos;s locations: today&apos;s coverage and guards on site, the upcoming roster, attendance, timesheets to approve, guard licences, incidents, patrols and alarms, and their invoices and quotes (whichever sections you share). They can approve timesheets, ask for hours to be adjusted, raise service requests and comment on incidents. They can&apos;t see other clients or change anything else.</DialogDescription>
        </DialogHeader>
        {secret && (
          <div className="rounded-lg border border-success/25 bg-success/[0.06] p-3 text-[13px]">
            <div className="font-medium">Pass these on securely. The password isn&apos;t shown again.</div>
            <div className="num mt-1">Email: {secret.email}<br />Password: {secret.password}</div>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => navigator.clipboard?.writeText(`Sign in at ${login}\nEmail: ${secret.email}\nPassword: ${secret.password}`)}><Copy /> Copy sign-in details</Button>
          </div>
        )}
        <div className="divide-y rounded-lg border">
          {users.length === 0 && <p className="px-4 py-5 text-center text-[13px] text-muted-foreground">No one has portal access yet.</p>}
          {users.map((u) => (
            <div key={u.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[13px]">
              <div className="min-w-0 flex-1"><div className="font-medium">{u.name}</div><div className="text-muted-foreground">{u.email}{u.lastLoginAt ? ` · last signed in ${new Date(u.lastLoginAt).toLocaleDateString("en-AU")}` : " · never signed in"}</div></div>
              {u.disabledAt && <Pill tone="red">Disabled</Pill>}
              <Button size="sm" variant="ghost" onClick={async () => { let pw = ""; if (await act(async () => { pw = (await api<{ password: string }>(`/api/clients/${cl.id}/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ action: "reset" }) })).password; }, "Password reset")) setSecret({ email: u.email, password: pw }); }}>Reset password</Button>
              <Button size="sm" variant="ghost" className={u.disabledAt ? "" : "text-destructive"} onClick={async () => { if (await act(() => api(`/api/clients/${cl.id}/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ action: u.disabledAt ? "enable" : "disable" }) }), u.disabledAt ? "Access restored" : "Access removed")) refresh(); }}>{u.disabledAt ? "Enable" : "Disable"}</Button>
            </div>
          ))}
        </div>
        <form className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={async (e) => {
          e.preventDefault();
          let r: { password: string; user: U } | null = null;
          if (await act(async () => { r = await api(`/api/clients/${cl.id}/users`, { method: "POST", body: JSON.stringify({ name, email }) }); }, "Portal access added")) {
            setSecret({ email: r!.user.email, password: r!.password }); setName(""); setEmail(""); refresh();
          }
        }}>
          <div className="space-y-1.5"><Label htmlFor="cpu-n">Name</Label><Input id="cpu-n" required value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="cpu-e">Email</Label><Input id="cpu-e" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <Button type="submit">Give access</Button>
        </form>
        <PortalSectionsEditor clientId={cl.id} />
        <DialogFooter><Button variant="outline" onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** This client's own list of portal sections, or the company's (Settings → Client portal). Owner only. */
function PortalSectionsEditor({ clientId }: { clientId: string }) {
  const act = useAct();
  const qc = useQueryClient();
  const key = ["client-portal-sections", clientId];
  const { data } = useQuery<{ override: PortalSection[] | null; company: PortalSection[]; effective: PortalSection[] }>({ queryKey: key, queryFn: () => api(`/api/clients/${clientId}/portal-sections`) });
  const [draft, setDraft] = React.useState<PortalSection[] | null>(null);
  React.useEffect(() => { setDraft(data ? data.override : null); }, [data]);
  if (!data) return null;
  const custom = draft !== null;
  const list = draft ?? data.company;
  const save = async (sections: PortalSection[] | null) => {
    if (await act(() => api(`/api/clients/${clientId}/portal-sections`, { method: "PUT", body: JSON.stringify({ sections }) }), "Portal sections saved")) qc.invalidateQueries({ queryKey: key });
  };
  return (
    <details className="rounded-lg border px-4 py-2.5 text-[13px]">
      <summary className="cursor-pointer font-medium">Sections this client sees <span className="font-normal text-muted-foreground">({data.override ? "own list" : "company default"})</span></summary>
      <div className="mt-2 space-y-2">
        <label className="flex items-center gap-2"><input type="checkbox" checked={custom} onChange={(e) => setDraft(e.target.checked ? [...data.company] : null)} /> Use a different list for this client</label>
        <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          {PORTAL_SECTIONS.map((s) => (
            <label key={s.key} className={`flex items-center gap-2 ${custom ? "" : "text-muted-foreground"}`}>
              <input type="checkbox" disabled={!custom} checked={list.includes(s.key)} onChange={(e) => setDraft(PORTAL_SECTIONS.map((x) => x.key).filter((k) => (k === s.key ? e.target.checked : list.includes(k))))} />
              {s.label}
            </label>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={() => save(draft)}>Save sections</Button>
        <p className="text-[12px] text-muted-foreground">Only an owner can change this.</p>
      </div>
    </details>
  );
}
