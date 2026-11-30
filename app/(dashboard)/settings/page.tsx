"use client";
import * as React from "react";
import { useSession } from "next-auth/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { SecurityCard } from "@/components/platform/security-card";

interface SettingsResp {
  settings: Record<string, string>;
  sms: { configured: boolean; twilioSidMasked: string; twilioFromNumber: string };
  compliance?: { nswApi: boolean; reminderJob: boolean };
}
interface Admin { id: string; email: string; name: string; role: string; createdAt: string; disabledAt: string | null }

const KEYS = [
  { key: "company_name", label: "Company name", type: "text" },
  { key: "timezone", label: "Timezone", type: "text" },
  { key: "default_pay_rate", label: "Default pay rate ($/hr)", type: "number" },
  { key: "sms_template_roster", label: "Outbound roster SMS template", type: "textarea" },
  { key: "sms_template_reply_summary", label: "Auto-reply summary template", type: "textarea" },
  { key: "sms_template_unparsed", label: "Auto-reply for unparsed replies", type: "textarea" },
];

export default function SettingsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<SettingsResp>({ queryKey: ["settings"], queryFn: () => api(`/api/settings`) });
  const { data: admins = [] } = useQuery<Admin[]>({ queryKey: ["admins"], queryFn: () => api(`/api/admins`) });

  const [form, setForm] = React.useState<Record<string, string>>({});
  React.useEffect(() => { if (data?.settings) setForm(data.settings); }, [data]);

  const [newAdmin, setNewAdmin] = React.useState({ email: "", name: "", password: "", role: "MANAGER" });

  async function save() {
    try {
      await api(`/api/settings`, { method: "PATCH", body: JSON.stringify(form) });
      toast({ title: "Settings saved", variant: "success" });
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e: unknown) {
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  const { data: session } = useSession();
  const isOwner = session?.user?.role === "OWNER";
  async function updateAdmin(a: Admin, body: Record<string, unknown>, ok: string, okDesc?: string) {
    try {
      await api(`/api/admins/${a.id}`, { method: "PATCH", body: JSON.stringify(body) });
      toast({ title: ok, description: okDesc, variant: "success" });
      qc.invalidateQueries({ queryKey: ["admins"] });
    } catch (e: unknown) {
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  async function createAdmin() {
    try {
      await api(`/api/admins`, { method: "POST", body: JSON.stringify(newAdmin) });
      setNewAdmin({ email: "", name: "", password: "", role: "MANAGER" });
      toast({ title: "Admin created", variant: "success" });
      qc.invalidateQueries({ queryKey: ["admins"] });
    } catch (e: unknown) {
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  return (
    <>
      <PageHeader title="Settings" description="Company, SMS templates, provider, and admin users." />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle>SMS Provider</CardTitle>
              {data?.sms.configured
                ? <Badge className="bg-success/[0.08] text-success border-success/25">LIVE — Twilio</Badge>
                : <Badge className="bg-rose-500/15 text-rose-700 border-rose-500/40">NOT CONFIGURED</Badge>}
            </div>
            <CardDescription>Outbound and inbound SMS run through Twilio.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="text-sm">
              <div><span className="text-muted-foreground">SID:</span> <span className="font-mono">{data?.sms.twilioSidMasked || "—"}</span></div>
              <div><span className="text-muted-foreground">From:</span> <span className="font-mono">{data?.sms.twilioFromNumber || "—"}</span></div>
            </div>
            {!data?.sms.configured && (
              <div className="text-xs text-muted-foreground bg-muted/40 rounded p-3 space-y-1">
                <p><strong>Twilio credentials are missing.</strong></p>
                <ol className="list-decimal pl-5 space-y-1">
                  <li>Set <code>TWILIO_ACCOUNT_SID</code>, <code>TWILIO_AUTH_TOKEN</code>, <code>TWILIO_FROM_NUMBER</code> in the environment.</li>
                  <li>Set <code>PUBLIC_BASE_URL</code> to your live HTTPS origin (e.g. <code>https://roster.example.com</code>).</li>
                  <li>In Twilio Console, point your number&apos;s messaging webhook to <code>/api/sms/webhook</code> (POST) and the status callback to <code>/api/sms/status</code>.</li>
                </ol>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Company</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {KEYS.filter((k) => !k.key.startsWith("sms_template")).map((k) => (
              <div className="space-y-1" key={k.key}>
                <Label>{k.label}</Label>
                <Input
                  type={k.type}
                  value={form[k.key] ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, [k.key]: e.target.value }))}
                />
              </div>
            ))}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Licence compliance</CardTitle>
            <CardDescription>How licence status affects rostering, and who gets reminded.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={form.compliance_block === "true"}
                onChange={(e) => setForm((f) => ({ ...f, compliance_block: e.target.checked ? "true" : "false" }))}
              />
              <span>
                <span className="font-medium">Block shifts for guards without a current, verified security licence</span>
                <span className="block text-xs text-muted-foreground">
                  When off, the roster only warns. When on, a shift can still be created with an override reason, which is recorded on the shift.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={form.compliance_reminders !== "false"}
                onChange={(e) => setForm((f) => ({ ...f, compliance_reminders: e.target.checked ? "true" : "false" }))}
              />
              <span>
                <span className="font-medium">Text guards before a licence expires</span>
                <span className="block text-xs text-muted-foreground">
                  Sent at 60, 30, 14 and 7 days, on the day, and a week after expiry if no renewal is on file.
                  {data?.compliance && !data.compliance.reminderJob && " The daily job isn't scheduled yet: set CRON_SECRET in the environment."}
                </span>
              </span>
            </label>
            <div className="text-xs text-muted-foreground border-t pt-3">
              NSW register lookups:{" "}
              {data?.compliance?.nswApi
                ? <span className="text-success font-medium">connected (API NSW)</span>
                : <>not connected. Set <code>NSW_API_KEY</code> and <code>NSW_API_SECRET</code> to check NSW security licences automatically. Other states are checked by an operator against the public register.</>}
            </div>
            <Button onClick={save}>Save settings</Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Open shifts</CardTitle>
            <CardDescription>How staff pick up unfilled shifts in the staff app.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={form.open_shift_approval === "true"}
                onChange={(e) => setForm((f) => ({ ...f, open_shift_approval: e.target.checked ? "true" : "false" }))}
              />
              <span>
                <span className="font-medium">Open shift claims need manager approval</span>
                <span className="block text-xs text-muted-foreground">
                  When off, the first eligible person to tap &ldquo;Take this shift&rdquo; gets it. When on, their request waits in Requests until a manager approves it.
                  Swaps always need a manager&apos;s approval.
                </span>
              </span>
            </label>
            <div className="space-y-2 border-t pt-4">
              <div className="text-[13px] font-medium">Modules</div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={(form.module_security ?? "true") !== "false"} onChange={(e) => setForm((f) => ({ ...f, module_security: e.target.checked ? "true" : "false" }))} />
                <span><span className="font-medium">Security operations</span><span className="block text-xs text-muted-foreground">Alarm response, mobile patrols and vehicles. Turn off if your company doesn&apos;t do security work: they disappear from the console and the staff app. Nothing is deleted. Owner only.</span></span>
              </label>
            </div>
            <div className="space-y-2 border-t pt-4">
              <div className="text-[13px] font-medium">Attendance and cover</div>
              <div className="space-y-1">
                <Label htmlFor="home-state">Home state</Label>
                <select id="home-state" className="h-9 w-full rounded-md border bg-background px-2 text-sm sm:w-64" value={form.home_state ?? ""} onChange={(e) => setForm((f) => ({ ...f, home_state: e.target.value }))}>
                  <option value="" disabled>From timezone</option>
                  {["VIC", "NSW", "QLD", "SA", "WA", "TAS", "ACT", "NT"].map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
                <p className="text-xs text-muted-foreground">State public holidays for locations that don&apos;t have a state set. Owner only.</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="geo-mode">Clock-in location check</Label>
                  <select id="geo-mode" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={form.geofence_mode ?? "flag"} onChange={(e) => setForm((f) => ({ ...f, geofence_mode: e.target.value }))}>
                    <option value="off">Off: don&apos;t check location</option>
                    <option value="flag">Flag: allow, mark as off site for review</option>
                    <option value="block">Block: refuse clock-in outside the radius</option>
                  </select>
                  <p className="text-xs text-muted-foreground">Applies to locations with coordinates set. Owner only.</p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="late-grace">Late after (minutes past start)</Label>
                  <Input id="late-grace" type="number" min="0" max="120" value={form.late_grace_mins ?? "10"} onChange={(e) => setForm((f) => ({ ...f, late_grace_mins: e.target.value }))} />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="cover-mode">When someone declines a shift</Label>
                  <select id="cover-mode" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={form.cover_mode ?? "manual"} onChange={(e) => setForm((f) => ({ ...f, cover_mode: e.target.value }))}>
                    <option value="manual">List it in Requests with the best replacements</option>
                    <option value="offer">Also offer it to the best replacements by text</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cover-count">Offer to how many people</Label>
                  <Input id="cover-count" type="number" min="1" max="10" value={form.cover_offer_count ?? "3"} onChange={(e) => setForm((f) => ({ ...f, cover_offer_count: e.target.value }))} />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="att-phones">Text attendance alerts to</Label>
                <Input id="att-phones" placeholder="+61412345678, +61498765432" value={form.attendance_alert_phones ?? ""} onChange={(e) => setForm((f) => ({ ...f, attendance_alert_phones: e.target.value }))} />
                <p className="text-xs text-muted-foreground">Mobile numbers of the managers or control room on call, separated by commas. Employees are also texted when they miss a clock-in or clock-out.</p>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={(form.attendance_alerts ?? "true") === "true"} onChange={(e) => setForm((f) => ({ ...f, attendance_alerts: e.target.checked ? "true" : "false" }))} />
                <span><span className="font-medium">Text managers about attendance problems</span><span className="block text-xs text-muted-foreground">Missed or late clock-ins, missing clock-outs, early finishes and off-site clock-ins. Each problem is sent once.</span></span>
              </label>
            </div>
            <Button onClick={save}>Save settings</Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Client portal</CardTitle>
            <CardDescription>What your clients see when they sign in to check their locations, roster, attendance and invoices. Give a client access from the Clients page.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                disabled={!isOwner}
                checked={form.client_portal_show_names === "true"}
                onChange={(e) => setForm((f) => ({ ...f, client_portal_show_names: e.target.checked ? "true" : "false" }))}
              />
              <span>
                <span className="font-medium">Show guard names to clients</span>
                <span className="block text-xs text-muted-foreground">
                  When off, clients see &ldquo;Guard&rdquo; and whether the guard&apos;s licence is verified, not who it is. Owner only.
                </span>
              </span>
            </label>
            <Button onClick={save} disabled={!isOwner}>Save settings</Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>SMS templates</CardTitle>
            <CardDescription>
              Placeholders: <code>{`{firstName}`}</code>, <code>{`{rosterName}`}</code>, <code>{`{shiftList}`}</code>,
              <code>{`{firstConfirmCode}`}</code>, <code>{`{confirmedCount}`}</code>, <code>{`{rejectedCount}`}</code>, <code>{`{pendingCount}`}</code>.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {KEYS.filter((k) => k.key.startsWith("sms_template")).map((k) => (
              <div className="space-y-1" key={k.key}>
                <Label>{k.label}</Label>
                <Textarea rows={6} value={form[k.key] ?? ""} onChange={(e) => setForm((f) => ({ ...f, [k.key]: e.target.value }))} />
              </div>
            ))}
            <Button onClick={save}>Save settings</Button>
          </CardContent>
        </Card>

        <SecurityCard isOwner={isOwner} selfId={session?.user?.id} />

        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>Admin users</CardTitle><CardDescription>Owners can add admins, change roles, reset passwords and disable access. Each change signs that person out.</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <Table>
              <TableHeader><TableRow><TableHead>Email</TableHead><TableHead>Name</TableHead><TableHead>Role</TableHead><TableHead>Added</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {admins.map((a) => (
                  <TableRow key={a.id} className={a.disabledAt ? "text-muted-foreground" : undefined}>
                    <TableCell>{a.email}</TableCell>
                    <TableCell>{a.name}</TableCell>
                    <TableCell>
                      <Badge className="border-border bg-muted text-foreground">{a.role === "OWNER" ? "Owner" : "Manager"}</Badge>
                      {a.disabledAt && <Badge className="ml-1.5 border-destructive/25 bg-destructive/[0.07] text-destructive">Disabled</Badge>}
                    </TableCell>
                    <TableCell className="num text-muted-foreground">{new Date(a.createdAt).toLocaleDateString("en-AU")}</TableCell>
                    <TableCell className="text-right">
                      {isOwner && a.id !== session?.user?.id && (
                        <span className="inline-flex gap-1">
                          <Button size="sm" variant="ghost" onClick={() => updateAdmin(a, { role: a.role === "OWNER" ? "MANAGER" : "OWNER" }, a.role === "OWNER" ? "Changed to manager" : "Made an owner")}>{a.role === "OWNER" ? "Make manager" : "Make owner"}</Button>
                          <Button size="sm" variant="ghost" onClick={() => { const p = window.prompt(`New password for ${a.name} (at least 10 characters)`); if (p) updateAdmin(a, { password: p }, "Password reset", "They've been signed out everywhere."); }}>Reset password</Button>
                          <Button size="sm" variant="ghost" className={a.disabledAt ? "" : "text-destructive"} onClick={() => updateAdmin(a, { disabled: !a.disabledAt }, a.disabledAt ? "Access restored" : "Access disabled")}>{a.disabledAt ? "Enable" : "Disable"}</Button>
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <div className="border-t pt-4 grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
              <div className="space-y-1"><Label>Email</Label><Input type="email" value={newAdmin.email} onChange={(e) => setNewAdmin((x) => ({ ...x, email: e.target.value }))} /></div>
              <div className="space-y-1"><Label>Name</Label><Input value={newAdmin.name} onChange={(e) => setNewAdmin((x) => ({ ...x, name: e.target.value }))} /></div>
              <div className="space-y-1"><Label>Password (10+)</Label><Input type="password" value={newAdmin.password} onChange={(e) => setNewAdmin((x) => ({ ...x, password: e.target.value }))} /></div>
              <div className="space-y-1"><Label>Role</Label>
                <Select value={newAdmin.role} onChange={(e) => setNewAdmin((x) => ({ ...x, role: e.target.value }))}>
                  <option value="MANAGER">Manager</option><option value="OWNER">Owner</option>
                </Select>
              </div>
              <Button onClick={createAdmin}>Add admin</Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
