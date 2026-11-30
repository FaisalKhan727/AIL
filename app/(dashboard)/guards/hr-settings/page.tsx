"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { Panel } from "@/components/ops/kit";
import { RestrictedNote } from "@/components/guards/record/shared";
import { api } from "@/lib/fetcher";
import { NES_RATES, type ChecklistKind, type ChecklistTemplates, type HrAccess, type LeaveSettings } from "@/lib/hr";

interface Settings {
  canAccess: boolean; isOwner: boolean;
  leave?: LeaveSettings; checklists?: ChecklistTemplates; defaultChecklists?: ChecklistTemplates; nesNote?: string; reminderPhones?: string;
  access?: HrAccess; admins?: { id: string; name: string; email: string; role: string }[];
}

function Toggle({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-[13px]">
      <input id={id} type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-medium">{label}</span>{hint && <span className="block text-[12px] text-muted-foreground">{hint}</span>}</span>
    </label>
  );
}

const pct = (n: number) => String(Math.round(n * 1_000_000) / 1_000_000);

export default function HrSettingsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<Settings>({ queryKey: ["hr-settings"], queryFn: () => api(`/api/hr/settings`) });
  const [access, setAccess] = React.useState<HrAccess | null>(null);
  const [leave, setLeave] = React.useState<LeaveSettings | null>(null);
  const [lists, setLists] = React.useState<ChecklistTemplates | null>(null);
  const [phones, setPhones] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!q.data?.canAccess) return;
    setAccess(q.data.access ?? null);
    setLeave(q.data.leave ?? null);
    setLists(q.data.checklists ?? null);
    setPhones(q.data.reminderPhones ?? "");
  }, [q.data]);

  async function save(part: string, body: Record<string, unknown>) {
    setBusy(part);
    try {
      await api(`/api/hr/settings`, { method: "PUT", body: JSON.stringify(body) });
      toast({ title: "HR settings saved", variant: "success" });
      qc.invalidateQueries({ queryKey: ["hr-settings"] });
    } catch (err) {
      toast({ title: "Couldn't save", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(null);
    }
  }

  const header = (
    <>
      <Link href="/guards" className="mb-2 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ChevronLeft className="h-4 w-4" /> Employees</Link>
      <PageHeader title="HR settings" description="Who can open HR records, leave balances and the onboarding and offboarding checklists." />
    </>
  );
  if (q.isError) return <>{header}<ErrorState onRetry={() => q.refetch()} /></>;
  if (!q.data) return <>{header}<Skeleton rows={6} /></>;
  if (!q.data.canAccess) return <>{header}<RestrictedNote /></>;
  const owner = q.data.isOwner;

  const updItem = (kind: ChecklistKind, i: number, patch: Partial<ChecklistTemplates[ChecklistKind][number]>) =>
    setLists((l) => (l ? { ...l, [kind]: l[kind].map((x, j) => (j === i ? { ...x, ...patch } : x)) } : l));

  return (
    <>
      {header}
      {!owner && <p className="mb-4 text-[13px] text-muted-foreground">Only an owner can change these settings.</p>}
      <div className="space-y-4">
        {owner && access && (
          <Panel title="HR access">
            <div className="space-y-3">
              <Toggle id="hr-restrict" label="Restrict HR records to selected admins" hint="HR and Documents tabs, conduct notes, personal details and leave balances. Owners always have access. Off: every owner and manager has access." checked={access.restricted} onChange={(v) => setAccess({ ...access, restricted: v })} />
              {access.restricted && (
                <div className="ml-6 space-y-1.5">
                  {(q.data.admins ?? []).filter((a) => a.role !== "OWNER").map((a) => (
                    <Toggle key={a.id} id={`hr-admin-${a.id}`} label={a.name} hint={a.email} checked={access.adminIds.includes(a.id)} onChange={(v) => setAccess({ ...access, adminIds: v ? [...access.adminIds, a.id] : access.adminIds.filter((x) => x !== a.id) })} />
                  ))}
                  {(q.data.admins ?? []).every((a) => a.role === "OWNER") && <p className="text-[13px] text-muted-foreground">No managers yet.</p>}
                </div>
              )}
              <Button size="sm" disabled={busy === "access"} onClick={() => save("access", { access })}>Save access</Button>
            </div>
          </Panel>
        )}

        {leave && (
          <Panel title="Leave balances">
            <div className="space-y-3">
              <Toggle id="leave-on" label="Show leave balances" hint="In the employee record and in the staff app. Set each person's opening balance in their HR tab." checked={leave.enabled} disabled={!owner} onChange={(v) => setLeave({ ...leave, enabled: v })} />
              <Toggle id="leave-accrue" label="Accrue from approved worked hours" hint="Adds leave for each approved timesheet hour after the opening balance, up to the standard week. Off: opening balance less approved leave." checked={leave.accrueFromHours} disabled={!owner} onChange={(v) => setLeave({ ...leave, accrueFromHours: v })} />
              {leave.accrueFromHours && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(["FULL_TIME", "PART_TIME"] as const).map((t) => (
                    <div key={t} className="rounded-md border p-3">
                      <div className="mb-2 text-[13px] font-medium">{t === "FULL_TIME" ? "Full-time" : "Part-time"} (hours of leave per hour worked)</div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1"><Label htmlFor={`${t}-a`}>Annual</Label><Input id={`${t}-a`} type="number" step="0.000001" min={0} max={1} disabled={!owner} value={pct(leave.rates[t].annual)} onChange={(e) => setLeave({ ...leave, rates: { ...leave.rates, [t]: { ...leave.rates[t], annual: Number(e.target.value) } } })} /></div>
                        <div className="space-y-1"><Label htmlFor={`${t}-p`}>Personal/carer&apos;s</Label><Input id={`${t}-p`} type="number" step="0.000001" min={0} max={1} disabled={!owner} value={pct(leave.rates[t].personal)} onChange={(e) => setLeave({ ...leave, rates: { ...leave.rates, [t]: { ...leave.rates[t], personal: Number(e.target.value) } } })} /></div>
                      </div>
                    </div>
                  ))}
                  <p className="text-[12px] text-muted-foreground sm:col-span-2">Defaults: annual {pct(NES_RATES.annual)} (4 weeks in 52), personal/carer&apos;s {pct(NES_RATES.personal)} (10 days in 52 weeks). Casual employees never accrue.</p>
                </div>
              )}
              <p className="text-[12px] text-muted-foreground">{q.data.nesNote}</p>
              {owner && <Button size="sm" disabled={busy === "leave"} onClick={() => save("leave", { leave })}>Save leave settings</Button>}
            </div>
          </Panel>
        )}

        {lists && (["ONBOARDING", "OFFBOARDING"] as const).map((kind) => (
          <Panel key={kind} title={`${kind === "ONBOARDING" ? "Onboarding" : "Offboarding"} checklist template`}>
            <p className="mb-3 text-[13px] text-muted-foreground">{kind === "ONBOARDING" ? "Copied to each new employee when they're added. Paperwork dates, a verified licence, a passed induction and an app sign-in tick their items automatically." : "Copied to an employee when they're deactivated. Access is revoked automatically at that point."} Changes apply to checklists started afterwards.</p>
            <ul className="space-y-2">
              {lists[kind].map((it, i) => (
                <li key={`${it.key}-${i}`} className="grid grid-cols-1 gap-2 rounded-md border p-2 sm:grid-cols-[1fr_7rem_auto_auto] sm:items-center">
                  <Input aria-label="Item" value={it.label} disabled={!owner} onChange={(e) => updItem(kind, i, { label: e.target.value })} />
                  <Input aria-label="Due after (days)" type="number" min={0} max={365} placeholder="Due (days)" disabled={!owner} value={it.dueDays ?? ""} onChange={(e) => updItem(kind, i, { dueDays: e.target.value === "" ? null : Number(e.target.value) })} />
                  <Toggle id={`${kind}-${i}-casual`} label="Casuals only" checked={Boolean(it.casualOnly)} disabled={!owner} onChange={(v) => updItem(kind, i, { casualOnly: v })} />
                  {owner && <Button size="sm" variant="ghost" aria-label="Remove item" className="text-destructive" onClick={() => setLists({ ...lists, [kind]: lists[kind].filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>}
                </li>
              ))}
            </ul>
            {owner && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setLists({ ...lists, [kind]: [...lists[kind], { key: `CUSTOM_${Date.now().toString(36).toUpperCase()}`, label: "", dueDays: 7 }] })}><Plus className="h-4 w-4" /> Add item</Button>
                <Button size="sm" variant="ghost" onClick={() => q.data?.defaultChecklists && setLists({ ...lists, [kind]: q.data.defaultChecklists[kind] })}>Reset to default</Button>
                <Button size="sm" disabled={busy === kind} onClick={() => save(kind, { checklists: { ...lists, [kind]: lists[kind].filter((x) => x.label.trim()) } })}>Save template</Button>
              </div>
            )}
          </Panel>
        ))}

        <Panel title="Expiry reminders">
          <div className="space-y-2">
            <p className="text-[13px] text-muted-foreground">Visas and documents with an expiry date are texted to the employee and to these numbers 60, 30 and 14 days before, and on the day. Empty: the attendance alert phones from Settings are used.</p>
            <Input aria-label="Reminder phones" placeholder="+61 4xx xxx xxx, +61 4xx xxx xxx" value={phones} disabled={!owner} onChange={(e) => setPhones(e.target.value)} />
            {owner && <Button size="sm" disabled={busy === "phones"} onClick={() => save("phones", { reminderPhones: phones })}>Save numbers</Button>}
          </div>
        </Panel>
      </div>
    </>
  );
}
