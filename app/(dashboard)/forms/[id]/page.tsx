"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronLeft, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/states";
import { MultiPick, Panel, useAct } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { FIELD_LABEL, FIELD_TYPES, STARTER_FORMS, fieldsSchema, type FieldType, type FormField } from "@/lib/field-ops/forms";

interface Form { id: string; name: string; description: string | null; fields: FormField[]; siteIds: string[]; active: boolean; notifyOnSubmit: boolean; attachToReport: boolean; submissions: number }

const slug = (s: string, taken: Set<string>) => {
  const base = s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "field";
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  return id;
};

export default function FormBuilderPage({ params }: { params: { id: string } }) {
  const isNew = params.id === "new";
  const router = useRouter();
  const qc = useQueryClient();
  const act = useAct();
  const { data } = useQuery<{ forms: Form[]; sites: { id: string; name: string }[] }>({ queryKey: ["forms"], queryFn: () => api(`/api/forms`) });
  const existing = data?.forms.find((f) => f.id === params.id);
  const [form, setForm] = React.useState<Omit<Form, "id" | "submissions"> | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (form || !data) return;
    if (isNew) setForm({ name: "", description: "", fields: [{ id: "q1", type: "yesno", label: "", required: true }], siteIds: [], active: true, notifyOnSubmit: false, attachToReport: false });
    else if (existing) setForm({ name: existing.name, description: existing.description, fields: existing.fields, siteIds: existing.siteIds, active: existing.active, notifyOnSubmit: existing.notifyOnSubmit, attachToReport: existing.attachToReport });
  }, [data, existing, isNew, form]);

  if (!data || !form) return <Skeleton rows={6} />;
  if (!isNew && !existing) return <p className="text-muted-foreground">Form not found.</p>;

  const setField = (i: number, patch: Partial<FormField>) => setForm({ ...form, fields: form.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const move = (i: number, d: -1 | 1) => { const fs = [...form.fields]; const j = i + d; if (j < 0 || j >= fs.length) return; [fs[i], fs[j]] = [fs[j], fs[i]]; setForm({ ...form, fields: fs }); };
  const add = (type: FieldType) => { const taken = new Set(form.fields.map((f) => f.id)); setForm({ ...form, fields: [...form.fields, { id: slug(`${type}_${form.fields.length + 1}`, taken), type, label: "", required: false, ...(type === "choice" ? { options: ["Option 1", "Option 2"] } : {}) }] }); };

  async function save() {
    // Ids from labels for new fields, so exports have readable columns.
    const taken = new Set<string>();
    const fields = form!.fields.map((f) => {
      const keep = existing?.fields.some((e) => e.id === f.id);
      const id = keep ? f.id : slug(f.label || f.id, taken);
      taken.add(id);
      return { ...f, id };
    });
    const check = fieldsSchema.safeParse(fields);
    if (!check.success) { setProblem(check.error.issues[0]?.message ?? "Check the fields."); return; }
    if (!form!.name.trim()) { setProblem("Name the form."); return; }
    setProblem(null);
    const body = { ...form, fields, description: form!.description || null };
    const ok = await act(async () => {
      if (isNew) { const r = await api<{ id: string }>(`/api/forms`, { method: "POST", body: JSON.stringify(body) }); router.replace(`/forms/${r.id}`); }
      else await api(`/api/forms/${params.id}`, { method: "PATCH", body: JSON.stringify(body) });
      await qc.invalidateQueries({ queryKey: ["forms"] });
    }, "Form saved");
    if (ok && isNew) setForm(null);
  }

  return (
    <>
      <Link href="/forms" className="mb-2 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ChevronLeft className="h-4 w-4" /> Forms</Link>
      <PageHeader
        title={isNew ? "New form" : form.name || "Form"}
        description={existing?.submissions ? `${existing.submissions} submissions. Changing the fields starts a new version; past submissions keep the fields they were filled in with.` : "Add the questions staff answer on the staff app."}
        actions={<>
          {!isNew && !existing?.submissions && <Button variant="outline" onClick={() => act(async () => { await api(`/api/forms/${params.id}`, { method: "DELETE" }); await qc.invalidateQueries({ queryKey: ["forms"] }); router.push("/forms"); }, "Deleted")}><Trash2 /> Delete</Button>}
          <Button onClick={save} data-testid="form-save">Save</Button>
        </>}
      />
      {isNew && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="text-muted-foreground">Start from an example:</span>
          {STARTER_FORMS.map((s) => <Button key={s.name} size="sm" variant="outline" onClick={() => setForm({ ...form, name: s.name, description: s.description, fields: s.fields })}>{s.name}</Button>)}
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-[1fr_20rem]">
        <div className="space-y-3">
          <div className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="fname">Name</Label><Input id="fname" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="form-name" /></div>
            <div className="space-y-1.5"><Label htmlFor="fdesc">Description (shown to staff)</Label><Input id="fdesc" value={form.description ?? ""} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          </div>
          {form.fields.map((f, i) => (
            <div key={i} className="rounded-lg border bg-card p-3" data-testid={`field-${i}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Field type" className="w-44" value={f.type} onChange={(e) => setField(i, { type: e.target.value as FieldType, ...(e.target.value === "choice" && !f.options ? { options: ["Option 1", "Option 2"] } : {}) })} data-testid={`field-type-${i}`}>
                  {FIELD_TYPES.map((t) => <option key={t} value={t}>{FIELD_LABEL[t]}</option>)}
                </Select>
                <Input aria-label="Question" placeholder={f.type === "heading" ? "Section title" : "Question or label"} className="min-w-[12rem] flex-1" value={f.label} onChange={(e) => setField(i, { label: e.target.value })} data-testid={`field-label-${i}`} />
                {f.type !== "heading" && <label className="flex items-center gap-1.5 text-[13px]"><input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required</label>}
                <span className="flex">
                  <Button size="icon" variant="ghost" aria-label="Move up" onClick={() => move(i, -1)}><ArrowUp /></Button>
                  <Button size="icon" variant="ghost" aria-label="Move down" onClick={() => move(i, 1)}><ArrowDown /></Button>
                  <Button size="icon" variant="ghost" aria-label="Remove field" onClick={() => setForm({ ...form, fields: form.fields.filter((_, j) => j !== i) })}><Trash2 /></Button>
                </span>
              </div>
              {f.type === "choice" && (
                <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto]">
                  <Textarea rows={3} aria-label="Choices, one per line" value={(f.options ?? []).join("\n")} onChange={(e) => setField(i, { options: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) })} />
                  <label className="flex items-center gap-1.5 text-[13px]"><input type="checkbox" checked={Boolean(f.multiple)} onChange={(e) => setField(i, { multiple: e.target.checked })} /> Allow several</label>
                </div>
              )}
              {f.type === "number" && (
                <div className="mt-2 flex gap-2">
                  <Input type="number" placeholder="Min" className="w-28" value={f.min ?? ""} onChange={(e) => setField(i, { min: e.target.value === "" ? null : Number(e.target.value) })} />
                  <Input type="number" placeholder="Max" className="w-28" value={f.max ?? ""} onChange={(e) => setField(i, { max: e.target.value === "" ? null : Number(e.target.value) })} />
                </div>
              )}
              {f.type !== "heading" && <Input className="mt-2" placeholder="Help text (optional)" value={f.help ?? ""} onChange={(e) => setField(i, { help: e.target.value || null })} />}
            </div>
          ))}
          <div className="flex flex-wrap gap-1.5">
            {FIELD_TYPES.map((t) => <Button key={t} size="sm" variant="outline" onClick={() => add(t)} data-testid={`add-${t}`}><Plus /> {FIELD_LABEL[t]}</Button>)}
          </div>
          {problem && <p className="notice-danger rounded-md border px-3 py-2 text-[13px]" role="alert">{problem}</p>}
        </div>
        <div className="space-y-4">
          <Panel title="Where it's used">
            <MultiPick label="Locations (none ticked: all locations)" options={data.sites.map((s) => ({ id: s.id, name: s.name }))} value={new Set(form.siteIds)} onChange={(v) => setForm({ ...form, siteIds: [...v] })} />
          </Panel>
          <Panel title="Options">
            <div className="space-y-2.5 text-[13px]">
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> <span>On: staff can fill it in</span></label>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={form.notifyOnSubmit} onChange={(e) => setForm({ ...form, notifyOnSubmit: e.target.checked })} data-testid="form-notify" /> <span>Notify the office on each submission (push to console users on the mobile app)</span></label>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={form.attachToReport} onChange={(e) => setForm({ ...form, attachToReport: e.target.checked })} data-testid="form-report" /> <span>Include submissions in client service reports</span></label>
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
