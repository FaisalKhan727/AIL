"use client";
import * as React from "react";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { useQuery } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { standingUnit, type PayRules } from "@/lib/payroll";
import { STAFF_COLUMNS, templateRows } from "@/lib/staff-import";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone?: () => void;
}
interface PlanRow { line: number; name: string; errors: string[]; warnings: string[]; action: "CREATE" | "UPDATE" | "SKIP" | "ERROR"; existingName: string | null }
interface Preview { rows: PlanRow[]; counts: { create: number; update: number; skip: number; error: number }; ignoredColumns: string[] }
interface Result { created: number; updated: number; skipped: number; errors: number; failed: { line: number; name: string; message: string }[]; trainingAssigned: number }
interface FileRows { name: string; headers: string[]; records: Record<string, unknown>[] }

const ACTION: Record<PlanRow["action"], [string, string]> = {
  CREATE: ["New", "bg-success/[0.08] text-success border-success/25"],
  UPDATE: ["Update", "bg-blue-500/10 text-blue-800 border-blue-500/30"],
  SKIP: ["Already added", "bg-muted text-muted-foreground border-border"],
  ERROR: ["Fix first", "bg-destructive/[0.07] text-destructive border-destructive/25"],
};
const pad = (n: number) => String(n).padStart(2, "0");

/** Read a CSV or Excel file into header names and row objects. Dates in Excel become yyyy-MM-dd. */
async function readFile(file: File): Promise<FileRows> {
  if (/\.(xlsx|xls)$/i.test(file.name)) {
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "", blankrows: false });
    const headers = (grid[0] ?? []).map((h) => String(h ?? "").trim());
    const records = grid.slice(1).map((row) => {
      const r: Record<string, unknown> = {};
      headers.forEach((h, i) => {
        const v = row[i];
        r[h] = v instanceof Date ? `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}` : v == null ? "" : String(v);
      });
      return r;
    }).filter((r) => Object.values(r).some((v) => String(v).trim()));
    return { name: file.name, headers, records };
  }
  const text = await file.text();
  const p = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ""), { header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim() });
  return { name: file.name, headers: p.meta.fields ?? [], records: p.data };
}

export function ImportGuardsDialog({ open, onOpenChange, onDone }: Props) {
  const { toast } = useToast();
  const { data: pay } = useQuery<{ rules: PayRules }>({ queryKey: ["pay-settings"], queryFn: () => api(`/api/payroll/settings`), enabled: open });
  const [file, setFile] = React.useState<FileRows | null>(null);
  const [update, setUpdate] = React.useState(false);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [result, setResult] = React.useState<Result | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [drag, setDrag] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) return;
    setFile(null); setPreview(null); setResult(null); setError(null); setUpdate(false); setBusy(false);
  }, [open]);

  const send = (f: FileRows, mode: "preview" | "import", updateExisting: boolean) =>
    api<Preview & Result>(`/api/guards/import`, { method: "POST", body: JSON.stringify({ headers: f.headers, records: f.records, mode, updateExisting }) });

  async function load(fl: File | undefined) {
    if (!fl) return;
    setError(null); setBusy(true);
    try {
      const f = await readFile(fl);
      if (!f.records.length) throw new Error("That file has no staff rows under the header row.");
      if (f.records.length > 2000) throw new Error("Import up to 2,000 staff at a time.");
      setFile(f);
      setPreview(await send(f, "preview", update));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that file");
      setFile(null);
    } finally { setBusy(false); }
  }
  async function toggleUpdate(v: boolean) {
    setUpdate(v);
    if (file) { setBusy(true); try { setPreview(await send(file, "preview", v)); } finally { setBusy(false); } }
  }
  async function run() {
    if (!file) return;
    setBusy(true);
    try {
      const r = await send(file, "import", update);
      setResult(r);
      toast({ title: `${r.created} employees added${r.updated ? `, ${r.updated} updated` : ""}`, variant: "success" });
      onDone?.();
    } catch (e) {
      toast({ title: "Import failed", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally { setBusy(false); }
  }

  function downloadTemplate(kind: "xlsx" | "csv") {
    const rows = templateRows();
    if (kind === "csv") {
      const blob = new Blob(["﻿" + Papa.unparse(rows)], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "vigilo-staff-template.csv"; a.click(); URL.revokeObjectURL(a.href);
      return;
    }
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = rows[0].map((h) => ({ wch: Math.max(12, h.length + 2) }));
    XLSX.utils.book_append_sheet(wb, ws, "Staff");
    const allow = (pay?.rules.allowances ?? []).filter((a) => standingUnit(a.unit)).map((a) => a.name).join("; ");
    const help = [
      ["Column", "Required", "What to put in it"],
      ["First name", "Yes", ""], ["Last name", "Yes", ""],
      ["Mobile", "Yes", "Australian mobile, e.g. 0412 345 678. Employees sign in to the app with a code sent here, and it's how existing employees are matched."],
      ["Email", "No", ""],
      ["Employment", "No", "Casual, Part-time or Full-time. Blank means Casual."],
      ["Base pay rate", "No", "Hourly rate before casual loading and penalties, e.g. 28.42"],
      ["Payroll ID", "No", "Their employee code in Xero, MYOB or Employment Hero"],
      ["Licence number", "No", "Security licence number"], ["Licence expiry", "No", "dd/mm/yyyy"],
      ["Permanent night", "No", "Yes if most rostered shifts include midnight to 6am"],
      ["Allowances", "No", `Paid every shift. Separate several with ;. One of: ${allow || "see Payroll → Pay rules"}`],
      ["Notes", "No", ""],
    ];
    const hs = XLSX.utils.aoa_to_sheet(help);
    hs["!cols"] = [{ wch: 16 }, { wch: 10 }, { wch: 110 }];
    XLSX.utils.book_append_sheet(wb, hs, "How to fill it in");
    XLSX.writeFile(wb, "vigilo-staff-template.xlsx");
  }

  const ok = preview ? preview.counts.create + preview.counts.update : 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Bulk import employees</DialogTitle>
          <DialogDescription>
            Add many employees at once from a spreadsheet. Each new employee is assigned the mandatory training and can sign in to the app with their mobile.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[["Added", result.created], ["Updated", result.updated], ["Skipped", result.skipped], ["Not imported", result.errors + result.failed.length]].map(([l, v]) => (
                <div key={l as string} className="rounded-md border bg-card px-3 py-2"><div className="eyebrow">{l}</div><div className="num text-xl font-semibold">{v}</div></div>
              ))}
            </div>
            {result.trainingAssigned > 0 && <p className="text-sm">{result.trainingAssigned} mandatory training assignments created. Staff see them in the app under Work.</p>}
            {result.failed.map((f) => <p key={f.line} className="text-sm text-destructive">Row {f.line} ({f.name}): {f.message}</p>)}
            <DialogFooter><Button onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
          </div>
        ) : !preview ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => downloadTemplate("xlsx")}><FileSpreadsheet className="h-4 w-4" /> Excel template</Button>
              <Button variant="outline" size="sm" onClick={() => downloadTemplate("csv")}><Download className="h-4 w-4" /> CSV template</Button>
            </div>
            <label
              htmlFor="staff-file"
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); load(e.dataTransfer.files?.[0]); }}
              className={cn("flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-10 text-center", drag ? "border-primary bg-primary/5" : "border-border")}
            >
              <Upload className="h-6 w-6 text-muted-foreground" />
              <span className="font-medium">{busy ? "Reading…" : "Drop a spreadsheet here, or choose a file"}</span>
              <span className="text-xs text-muted-foreground">Excel (.xlsx) or CSV, one person per row, with a header row</span>
              <input ref={input} id="staff-file" type="file" accept=".csv,.xlsx,.xls,text/csv" className="sr-only" onChange={(e) => { load(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            {error && <p className="notice-warn rounded-md border px-3 py-2 text-sm">{error}</p>}
            <div className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Columns:</span>{" "}
              {STAFF_COLUMNS.map((c) => `${c.label}${c.required ? " (required)" : ""}`).join(", ")}. Column names from other systems such as &ldquo;Surname&rdquo; or &ldquo;Phone&rdquo; are recognised; other columns are ignored.
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{file?.name}</span>
              <span className="text-muted-foreground">· {preview.rows.length} rows</span>
              <span className="ml-auto flex flex-wrap gap-1.5">
                {preview.counts.create > 0 && <span className={cn("rounded border px-1.5 py-0.5 text-xs", ACTION.CREATE[1])}>{preview.counts.create} new</span>}
                {preview.counts.update > 0 && <span className={cn("rounded border px-1.5 py-0.5 text-xs", ACTION.UPDATE[1])}>{preview.counts.update} to update</span>}
                {preview.counts.skip > 0 && <span className={cn("rounded border px-1.5 py-0.5 text-xs", ACTION.SKIP[1])}>{preview.counts.skip} already added</span>}
                {preview.counts.error > 0 && <span className={cn("rounded border px-1.5 py-0.5 text-xs", ACTION.ERROR[1])}>{preview.counts.error} with problems</span>}
              </span>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={update} disabled={busy} onChange={(e) => toggleUpdate(e.target.checked)} />
              <span>Update employees who are already in Vigilo<span className="block text-xs text-muted-foreground">Matched by mobile. Only the columns in the file are changed.</span></span>
            </label>
            {preview.ignoredColumns.length > 0 && <p className="text-xs text-muted-foreground">Ignored columns: {preview.ignoredColumns.join(", ")}</p>}
            <div className="max-h-[45vh] overflow-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-card text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Result</th><th className="px-3 py-2">Notes</th></tr>
                </thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.line} className="border-t align-top">
                      <td className="num px-3 py-1.5 text-muted-foreground">{r.line}</td>
                      <td className="px-3 py-1.5 font-medium">{r.name}</td>
                      <td className="px-3 py-1.5"><span className={cn("whitespace-nowrap rounded border px-1.5 py-0.5 text-xs", ACTION[r.action][1])}>{ACTION[r.action][0]}</span></td>
                      <td className="px-3 py-1.5 text-xs">
                        {r.errors.map((e) => <div key={e} className="text-destructive">{e}</div>)}
                        {r.action === "SKIP" && <div className="text-muted-foreground">Mobile already belongs to {r.existingName}. Tick &ldquo;Update&rdquo; to change their details.</div>}
                        {r.action === "UPDATE" && r.existingName !== r.name && <div className="text-muted-foreground">Updates {r.existingName}</div>}
                        {!r.errors.length && r.warnings.map((w) => <div key={w} className="text-warning">{w}</div>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.counts.error > 0 && <p className="text-xs text-muted-foreground">Rows with problems are left out. Fix them in the spreadsheet and import it again; employees already added are skipped.</p>}
            <DialogFooter className="dialog-footer-sticky">
              <Button variant="outline" disabled={busy} onClick={() => { setPreview(null); setFile(null); }}>Choose another file</Button>
              <Button disabled={busy || ok === 0} onClick={run}>{busy ? "Working…" : ok ? `Import ${ok} ${ok === 1 ? "employee" : "employees"}` : "Nothing to import"}</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
