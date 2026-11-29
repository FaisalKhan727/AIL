"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, UserPlus } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { COURSE_CATEGORIES, type QuizQuestion } from "@/lib/ops";
import { TRAINING_LIBRARY } from "@/lib/training-library";

const LOCKED = new Set(TRAINING_LIBRARY.filter((c) => c.mandatory).map((c) => c.key));
import { DataTable, MultiPick, Pill, ResourceDialog, Stat, StatusPill, Tabs, auDate, useAct, type Col } from "@/components/ops/kit";

interface Course {
  id: string; title: string; category: string; description: string | null; content: string; mandatory: boolean; renewalMonths: number | null;
  passMark: number; questions: QuizQuestion[]; active: boolean; enrollments: { status: string }[]; libraryKey: string | null; dueDays: number;
}
interface Enrollment {
  id: string; guardId: string; guardName: string | null; status: string; score: number | null; attempts: number; dueAt: string | null; completedAt: string | null; expiresAt: string | null;
  course: { title: string; mandatory: boolean; passMark: number };
}
interface EnrollResp { enrollments: Enrollment[]; guards: { id: string; name: string }[] }

const blankQ = (): QuizQuestion => ({ q: "", options: ["", ""], answer: 0 });

export default function TrainingPage() {
  const qc = useQueryClient();
  const act = useAct();
  const [tab, setTab] = React.useState<"courses" | "staff" | "records">("courses");
  const [library, setLibrary] = React.useState<Course | null>(null);
  const courses = useQuery<Course[]>({ queryKey: ["courses"], queryFn: () => api(`/api/courses`) });
  const records = useQuery<EnrollResp>({ queryKey: ["enrollments"], queryFn: () => api(`/api/enrollments`), refetchInterval: 60_000 });
  const [open, setOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Course | undefined>();
  const [questions, setQuestions] = React.useState<QuizQuestion[]>([]);
  const [assignFor, setAssignFor] = React.useState<string | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["courses"] }); qc.invalidateQueries({ queryKey: ["enrollments"] }); };
  // Loading the courses installs the training library and assigns it on a
  // company's first visit; reload the records once that has happened.
  const coursesLoaded = courses.isSuccess;
  React.useEffect(() => { if (coursesLoaded) qc.invalidateQueries({ queryKey: ["enrollments"] }); }, [coursesLoaded, qc]);

  function edit(c?: Course) {
    if (c?.libraryKey) { setLibrary(c); return; }
    setEditing(c);
    setQuestions(c ? c.questions.map((q) => ({ ...q, options: [...q.options] })) : []);
    setOpen(true);
  }
  const setQ = (i: number, patch: Partial<QuizQuestion>) => setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));

  const all = courses.data ?? [];
  const enr = records.data?.enrollments ?? [];
  const now = Date.now();
  const overdue = enr.filter((e) => e.status !== "PASSED" && e.dueAt && +new Date(e.dueAt) < now);
  const scores = enr.filter((e) => e.status === "PASSED" && e.score !== null).map((e) => e.score as number);
  const staff = records.data?.guards ?? [];
  const mandatoryIds = new Set(all.filter((c) => c.mandatory && c.active).map((c) => c.id));
  const compliance = staff.map((g) => {
    const mine = enr.filter((e) => e.guardId === g.id && e.course.mandatory);
    const done = mine.filter((e) => e.status === "PASSED").length;
    const late = mine.filter((e) => e.status !== "PASSED" && e.dueAt && +new Date(e.dueAt) < now).length;
    return { id: g.id, name: g.name, total: mandatoryIds.size, done, late };
  }).sort((a, b) => a.done / (a.total || 1) - b.done / (b.total || 1) || a.name.localeCompare(b.name));
  const fullyTrained = compliance.filter((c) => c.total && c.done >= c.total).length;

  const cCols: Col<Course>[] = [
    { h: "Course", c: (c) => <><span className="font-medium">{c.title}</span>{c.libraryKey && <Pill tone="blue" className="ml-2">Vigilo library</Pill>}{!c.active && <Pill tone="grey" className="ml-2">Archived</Pill>}{c.description && <div className="max-w-md truncate text-xs text-muted-foreground">{c.description}</div>}</> },
    { h: "Category", c: (c) => <span className="text-xs text-muted-foreground">{c.category}</span> },
    { h: "Required", c: (c) => (c.mandatory ? <Pill tone="amber">Mandatory · all staff</Pill> : <Pill tone="grey">Optional</Pill>) },
    { h: "Quiz", c: (c) => (c.questions.length ? <span className="num whitespace-nowrap text-xs">{c.questions.length} q · pass {c.passMark}%</span> : <span className="text-xs text-muted-foreground">Read only</span>) },
    { h: "Renewal", c: (c) => (c.renewalMonths ? `${c.renewalMonths} months` : <span className="text-muted-foreground">Never</span>) },
    { h: "Completion", c: (c) => { const done = c.enrollments.filter((e) => e.status === "PASSED").length; return c.enrollments.length ? <span className="num">{done}/{c.enrollments.length} <span className="text-muted-foreground">({Math.round((done / c.enrollments.length) * 100)}%)</span></span> : <span className="text-muted-foreground">Not assigned</span>; } },
    { h: "", className: "text-right", c: (c) => (
      <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        {!c.mandatory && <Button size="sm" variant="outline" onClick={() => setAssignFor(c.id)}><UserPlus className="h-3.5 w-3.5" /> Assign</Button>}
        {!c.libraryKey && <Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label="Delete course" onClick={async () => {
          if (!confirm(`Delete "${c.title}" and every guard's record for it? Archive it instead to keep the records.`)) return;
          if (await act(() => api(`/api/courses/${c.id}`, { method: "DELETE" }), "Course deleted")) refresh();
        }}><Trash2 className="h-3.5 w-3.5" /></Button>}
      </span>
    ) },
  ];
  const rCols: Col<Enrollment>[] = [
    { h: "Guard", c: (e) => <span className="font-medium">{e.guardName ?? "Removed guard"}</span> },
    { h: "Course", c: (e) => <>{e.course.title}{e.course.mandatory && <Pill tone="amber" className="ml-2">Mandatory</Pill>}</> },
    { h: "Status", c: (e) => <StatusPill status={e.status} /> },
    { h: "Score", c: (e) => (e.score === null ? "—" : <span className="num">{e.score}%</span>) },
    { h: "Attempts", c: (e) => <span className="num">{e.attempts}</span> },
    { h: "Due", c: (e) => <span className={e.status !== "PASSED" && e.dueAt && +new Date(e.dueAt) < now ? "text-destructive" : ""}>{auDate(e.dueAt)}</span> },
    { h: "Completed", c: (e) => auDate(e.completedAt) },
    { h: "Certificate expires", c: (e) => (e.status === "PASSED" ? (e.expiresAt ? <span className={+new Date(e.expiresAt) < now ? "text-destructive" : ""}>{auDate(e.expiresAt)}</span> : "No expiry") : "—") },
    { h: "", c: (e) => e.status !== "PASSED" && (
      <Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label="Unassign" onClick={async () => {
        if (await act(() => api(`/api/enrollments/${e.id}`, { method: "DELETE" }), "Unassigned")) refresh();
      }}><Trash2 className="h-3.5 w-3.5" /></Button>
    ) },
  ];

  return (
    <>
      <PageHeader title="Training" description="Mandatory training from the Vigilo library is assigned to every staff member automatically and completed as a quiz in the app. Add your own courses for site inductions and company procedures."
        actions={<Button onClick={() => edit()}><Plus className="h-4 w-4" /> Add company course</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Stat label="Staff fully trained" value={staff.length ? `${fullyTrained}/${staff.length}` : "—"} sub={`${mandatoryIds.size} mandatory courses`} />
        <Stat label="Assignments open" value={enr.filter((e) => e.status !== "PASSED").length} />
        <Stat label="Overdue" value={overdue.length} tone={overdue.length ? "text-warning" : undefined} />
        <Stat label="Average pass score" value={scores.length ? `${Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)}%` : "—"} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: "courses", label: "Courses", count: all.length }, { key: "staff", label: "Staff compliance", count: staff.length }, { key: "records", label: "Training records", count: enr.length }]} />
      {tab === "courses" && <DataTable cols={cCols} rows={all} onRow={edit} loading={courses.isLoading} error={courses.isError} onRetry={() => courses.refetch()} empty="No courses yet." />}
      {tab === "staff" && (
        <DataTable
          cols={[
            { h: "Staff member", c: (r) => <span className="font-medium">{r.name}</span> },
            { h: "Mandatory training", c: (r) => (
              <span className="flex items-center gap-2">
                <span className="h-2 w-32 overflow-hidden rounded bg-muted"><span className={`block h-full ${r.done >= r.total ? "bg-emerald-600" : "bg-amber-500"}`} style={{ width: `${r.total ? (r.done / r.total) * 100 : 0}%` }} /></span>
                <span className="num text-xs">{r.done}/{r.total}</span>
              </span>
            ) },
            { h: "Status", c: (r) => (r.total && r.done >= r.total ? <Pill tone="green">Complete</Pill> : r.late ? <Pill tone="red">{r.late} overdue</Pill> : <Pill tone="amber">In progress</Pill>) },
          ]}
          rows={compliance}
          empty="No active staff yet."
        />
      )}
      {tab === "records" && <DataTable cols={rCols} rows={enr} loading={records.isLoading} error={records.isError} onRetry={() => records.refetch()} empty="Nothing assigned yet." />}

      <ResourceDialog
        open={open}
        onOpenChange={setOpen}
        title={editing ? "Edit course" : "New course"}
        endpoint="/api/courses"
        initial={editing as unknown as Record<string, unknown> | undefined}
        extraPayload={() => ({ questions: questions.filter((q) => q.q.trim()).map((q) => ({ ...q, options: q.options.filter((o) => o.trim()) })) })}
        onSaved={refresh}
        fields={[
          { name: "title", label: "Title", required: true },
          { name: "category", label: "Category", type: "select", required: true, options: COURSE_CATEGORIES.map((c) => ({ value: c, label: c })) },
          { name: "description", label: "One-line summary" },
          { name: "content", label: "Course material", type: "textarea", required: true, hint: "Plain text. Blank lines start a new paragraph." },
          { name: "passMark", label: "Pass mark (%)", type: "number", half: true },
          { name: "renewalMonths", label: "Renew every (months)", type: "number", half: true, clearable: true, hint: "Leave blank if it never expires" },
          { name: "dueDays", label: "Due within (days of being assigned)", type: "number", half: true },
          { name: "mandatory", label: "Mandatory: assign to every staff member automatically", type: "checkbox" },
          { name: "active", label: "Active", type: "checkbox" },
        ]}
      >
        <div className="space-y-2 border-t pt-3">
          <div className="flex items-baseline justify-between"><span className="label">Quiz questions</span><span className="text-xs text-muted-foreground">Select the correct answer for each</span></div>
          {questions.length === 0 && <p className="text-xs text-muted-foreground">No quiz: guards pass by reading the material and confirming.</p>}
          <ol className="max-h-72 space-y-3 overflow-y-auto pr-1">
            {questions.map((q, i) => (
              <li key={i} className="rounded-md border bg-background/40 p-2.5">
                <div className="flex gap-2">
                  <span className="num pt-2 text-xs text-muted-foreground">{i + 1}</span>
                  <Input placeholder="Question" value={q.q} onChange={(e) => setQ(i, { q: e.target.value })} />
                  <Button type="button" variant="ghost" className="px-2 text-destructive" aria-label="Remove question" onClick={() => setQuestions((x) => x.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
                <div className="mt-2 space-y-1.5 pl-5">
                  {q.options.map((o, k) => (
                    <div key={k} className="flex items-center gap-2">
                      <input type="radio" name={`q${i}`} aria-label={`Option ${k + 1} is correct`} checked={q.answer === k} onChange={() => setQ(i, { answer: k })} />
                      <Input className="h-8" placeholder={`Option ${k + 1}`} value={o} onChange={(e) => setQ(i, { options: q.options.map((x, m) => (m === k ? e.target.value : x)) })} />
                      {q.options.length > 2 && <button type="button" className="text-xs text-muted-foreground hover:text-destructive" onClick={() => setQ(i, { options: q.options.filter((_, m) => m !== k), answer: q.answer >= k && q.answer > 0 ? q.answer - 1 : q.answer })}>remove</button>}
                    </div>
                  ))}
                  {q.options.length < 6 && <button type="button" className="text-xs text-cyan hover:underline" onClick={() => setQ(i, { options: [...q.options, ""] })}>+ option</button>}
                </div>
              </li>
            ))}
          </ol>
          <Button type="button" size="sm" variant="outline" onClick={() => setQuestions((q) => [...q, blankQ()])}><Plus className="h-3.5 w-3.5" /> Add question</Button>
        </div>
      </ResourceDialog>

      <LibraryDialog course={library} onClose={() => setLibrary(null)} onSaved={refresh} />
      <AssignDialog courseId={assignFor} courses={all} guards={records.data?.guards ?? []} onClose={() => setAssignFor(null)} onDone={refresh} />
    </>
  );
}

function AssignDialog({ courseId, courses, guards, onClose, onDone }: { courseId: string | null; courses: Course[]; guards: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [due, setDue] = React.useState("");
  const [sms, setSms] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setPicked(new Set()); setDue(""); setSms(false); setBusy(false); }, [courseId]);
  const course = courses.find((c) => c.id === courseId);
  if (!course) return null;

  async function submit() {
    setBusy(true);
    try {
      const r = await api<{ assigned: number; alreadyHad: number; texted: number }>(`/api/enrollments`, { method: "POST", body: JSON.stringify({ courseId, guardIds: Array.from(picked), dueAt: due, sms }) });
      toast({
        title: "Course assigned",
        description: `${r.assigned} assigned${r.alreadyHad ? `, ${r.alreadyHad} already had it` : ""}${sms ? `, ${r.texted} texted` : ""}`,
        variant: "success",
      });
      onDone();
      onClose();
    } catch (e) {
      toast({ title: "Couldn't assign", description: e instanceof Error ? e.message : "", variant: "error" });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Assign course</DialogTitle><DialogDescription>{course.title}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2 text-xs">
            <button type="button" className="text-cyan hover:underline" onClick={() => setPicked(new Set(guards.map((g) => g.id)))}>Select all</button>
            <button type="button" className="text-muted-foreground hover:underline" onClick={() => setPicked(new Set())}>Clear</button>
          </div>
          <MultiPick label="Guards" options={guards} value={picked} onChange={setPicked} />
          <div className="space-y-1"><Label htmlFor="due">Complete by (optional)</Label><Input id="due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} /> Text each guard that it has been assigned</label>
        </div>
        <DialogFooter className="dialog-footer-sticky">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={picked.size === 0 || busy} onClick={submit}>{busy ? "Assigning…" : `Assign to ${picked.size}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LibraryDialog({ course, onClose, onSaved }: { course: Course | null; onClose: () => void; onSaved: () => void }) {
  const act = useAct();
  const [due, setDue] = React.useState("14");
  const [mandatory, setMandatory] = React.useState(false);
  const [active, setActive] = React.useState(true);
  React.useEffect(() => { if (course) { setDue(String(course.dueDays)); setMandatory(course.mandatory); setActive(course.active); } }, [course]);
  if (!course) return null;
  const locked = course.mandatory && course.libraryKey !== null && LOCKED.has(course.libraryKey);
  const save = async () => {
    const ok = await act(() => api(`/api/courses/${course.id}`, { method: "PATCH", body: JSON.stringify({ dueDays: Number(due) || 14, ...(locked ? {} : { mandatory, active }) }) }), "Course updated");
    if (ok) { onSaved(); onClose(); }
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{course.title}</DialogTitle>
          <DialogDescription>
            From the Vigilo training library. The material and quiz are kept up to date by Vigilo{locked ? " and every staff member must complete it" : ""}. Pass mark {course.passMark}%{course.renewalMonths ? `, renewed every ${course.renewalMonths} months` : ""}.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1 text-sm">
          {course.content.split(/\n{2,}/).map((para, i) => (
            <div key={i}>{para.split("\n").map((line, j) => (line.startsWith("- ") ? <div key={j} className="pl-3">• {line.slice(2)}</div> : <p key={j}>{line}</p>))}</div>
          ))}
          <div className="border-t pt-3">
            <div className="label mb-2">Quiz ({course.questions.length} questions)</div>
            <ol className="space-y-2">
              {course.questions.map((q, i) => (
                <li key={i}><span className="font-medium">{i + 1}. {q.q}</span>
                  <ul className="pl-4 text-muted-foreground">{q.options.map((o, k) => <li key={k} className={k === q.answer ? "font-medium text-success" : ""}>{k === q.answer ? "✓ " : "· "}{o}</li>)}</ul>
                </li>
              ))}
            </ol>
          </div>
        </div>
        <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="lib-due">Due within (days of being assigned)</Label><Input id="lib-due" type="number" min={1} max={365} value={due} onChange={(e) => setDue(e.target.value)} /></div>
          {!locked && (
            <div className="space-y-2 pt-1 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={mandatory} onChange={(e) => setMandatory(e.target.checked)} /> Mandatory: assign to every staff member</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Available to staff</label>
            </div>
          )}
        </div>
        <DialogFooter className="dialog-footer-sticky">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
