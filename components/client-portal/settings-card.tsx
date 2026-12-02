"use client";
// Settings → Client portal: what clients see in the portal, and how client
// timesheet approval works. Edits the page's settings form and saves with it
// (PATCH /api/settings, owner only).
import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AUTO_APPROVE_KEY, INVOICE_REQUIRES_APPROVAL_KEY, PORTAL_SECTIONS, SECTIONS_KEY, SECTION_PRESETS, SHOW_LICENCE_NUMBERS_KEY, effectiveSections, type PortalSection,
} from "@/lib/client-timesheets";

type Form = Record<string, string>;

function Check({ checked, disabled, onChange, title, hint, testId }: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void; title: string; hint: string; testId?: string }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-1" disabled={disabled} checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      <span><span className="font-medium">{title}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
    </label>
  );
}

export function ClientPortalSettingsCard({ form, setForm, isOwner, onSave }: { form: Form; setForm: React.Dispatch<React.SetStateAction<Form>>; isOwner: boolean; onSave: () => void }) {
  const sections = effectiveSections(form[SECTIONS_KEY]);
  const setSections = (list: PortalSection[]) => setForm((f) => ({ ...f, [SECTIONS_KEY]: JSON.stringify(list) }));
  const toggle = (k: PortalSection, on: boolean) => setSections(PORTAL_SECTIONS.map((s) => s.key).filter((x) => (x === k ? on : sections.includes(x))));
  const flag = (k: string, v: boolean) => setForm((f) => ({ ...f, [k]: v ? "true" : "false" }));
  const preset = SECTION_PRESETS.find((p) => p.sections.length === sections.length && p.sections.every((s) => sections.includes(s)));

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle>Client portal</CardTitle>
        <CardDescription>What your clients see when they sign in to check on their locations, and how they approve timesheets. Give a client access from the Clients page. Owner only.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <div className="text-[13px] font-medium">Sections clients see</div>
          <div className="flex flex-wrap gap-2">
            {SECTION_PRESETS.map((p) => (
              <Button key={p.key} type="button" size="sm" variant={preset?.key === p.key ? "default" : "outline"} disabled={!isOwner} onClick={() => setSections(p.sections)} data-testid={`preset-${p.key}`}>{p.label}</Button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-3">
            {PORTAL_SECTIONS.map((s) => (
              <label key={s.key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={!isOwner} checked={sections.includes(s.key)} onChange={(e) => toggle(s.key, e.target.checked)} data-testid={`section-${s.key}`} />
                {s.label}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">The overview and the client&apos;s sign-in security are always shown. A client can have its own list on its Portal access dialog. The activity log and visitor log also follow the field operations settings.</p>
        </div>

        <div className="space-y-3 border-t pt-4">
          <Check disabled={!isOwner} checked={form.client_portal_show_names === "true"} onChange={(v) => flag("client_portal_show_names", v)} title="Show guard names to clients" hint="When off, clients see “Guard 1”, “Guard 2” and whether each guard's licence is verified, not who it is." />
          <Check disabled={!isOwner} checked={form[SHOW_LICENCE_NUMBERS_KEY] === "true"} onChange={(v) => flag(SHOW_LICENCE_NUMBERS_KEY, v)} title="Show licence numbers to clients" hint="Off by default. Clients always see licence type, state, expiry and verification; documents and photos are never shared." testId="show-licence-numbers" />
        </div>

        <div className="space-y-3 border-t pt-4">
          <div className="text-[13px] font-medium">Client timesheet approval</div>
          <div className="space-y-1">
            <Label htmlFor="cp-auto">Approve automatically after (days)</Label>
            <Input id="cp-auto" type="number" min="0" max="60" className="w-32" disabled={!isOwner} value={form[AUTO_APPROVE_KEY] ?? "0"} onChange={(e) => setForm((f) => ({ ...f, [AUTO_APPROVE_KEY]: e.target.value }))} />
            <p className="text-xs text-muted-foreground">Shifts a client hasn&apos;t approved or queried are approved for them this many days after the week (Monday to Sunday) ends. 0 turns it off.</p>
          </div>
          <Check disabled={!isOwner} checked={form[INVOICE_REQUIRES_APPROVAL_KEY] === "true"} onChange={(v) => flag(INVOICE_REQUIRES_APPROVAL_KEY, v)} title="Only invoice hours the client approved" hint="Shifts waiting on the client are left off invoices until approved (or approved automatically). Shifts with an open hours query are always left off." testId="invoice-requires-approval" />
        </div>
        <Button onClick={onSave} disabled={!isOwner} data-testid="client-portal-save">Save settings</Button>
      </CardContent>
    </Card>
  );
}
