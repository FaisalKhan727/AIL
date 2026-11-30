import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { auditAdmin } from "@/lib/server/audit";
import { jsonError, requireAdmin } from "@/lib/api";
import { employeeLimit } from "@/lib/server/subscription";
import { adoptLegacyLicence } from "@/lib/server/licences";
import { getPaySettings } from "@/lib/server/payroll";
import { enrolMandatory, installLibrary } from "@/lib/server/training";
import { checkStaffRows, mapHeaders, type StaffKey, type StaffRow } from "@/lib/staff-import";

const schema = z.object({
  headers: z.array(z.string().max(100)).min(1).max(60),
  records: z.array(z.record(z.string(), z.unknown())).min(1).max(2000),
  mode: z.enum(["preview", "import"]),
  updateExisting: z.boolean().default(false),
});

/**
 * Bulk staff import. The browser reads the CSV or Excel file and sends its
 * rows; "preview" checks them and says what would happen to each, "import"
 * does it. Staff are matched to existing records by mobile number.
 */
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Send the file's rows", 400);
  const { headers, records, mode, updateExisting } = parsed.data;

  const { map, missing, ignored } = mapHeaders(headers);
  if (missing.length) return jsonError(`The file needs these columns: ${missing.join(", ")}. Download the template to see the layout.`, 400);
  const present = new Set<StaffKey>(Object.values(map));
  const { rules } = await getPaySettings(auth.companyId);
  const rows = checkStaffRows(records, map, rules.allowances);

  const phones = rows.flatMap((r) => (r.data ? [r.data.phone] : []));
  const existing = new Map(
    (await prisma.guard.findMany({ where: { companyId: auth.companyId, phone: { in: phones } }, select: { id: true, phone: true, firstName: true, lastName: true } })).map((g) => [g.phone, g]),
  );
  const plan = rows.map((r) => ({
    line: r.line,
    name: r.name,
    errors: r.errors,
    warnings: r.warnings,
    action: r.errors.length ? "ERROR" : existing.has(r.data!.phone) ? (updateExisting ? "UPDATE" : "SKIP") : "CREATE",
    existingName: r.data && existing.get(r.data.phone) ? `${existing.get(r.data.phone)!.firstName} ${existing.get(r.data.phone)!.lastName}` : null,
  }));
  const counts = {
    create: plan.filter((p) => p.action === "CREATE").length,
    update: plan.filter((p) => p.action === "UPDATE").length,
    skip: plan.filter((p) => p.action === "SKIP").length,
    error: plan.filter((p) => p.action === "ERROR").length,
  };
  if (mode === "preview") return NextResponse.json({ rows: plan, counts, ignoredColumns: ignored });
  const over = await employeeLimit(auth.companyId, counts.create);
  if (over) return over;

  const actor = `${auth.session.user.name || "Admin"} (bulk import)`;
  const createdIds: string[] = [];
  const failed: { line: number; name: string; message: string }[] = [];
  for (const [i, r] of rows.entries()) {
    const p = plan[i];
    if (!r.data || (p.action !== "CREATE" && p.action !== "UPDATE")) continue;
    const d = r.data;
    // On update, only columns that are in the file are changed.
    const pick = <K extends StaffKey>(k: K, v: unknown) => (present.has(k) ? v : undefined);
    const fields = (x: StaffRow): Omit<Prisma.GuardUncheckedCreateInput, "companyId" | "phone"> => ({
      firstName: x.firstName,
      lastName: x.lastName,
      email: pick("email", x.email) as string | null | undefined,
      employmentType: pick("employmentType", x.employmentType) as string | undefined,
      payRate: pick("payRate", x.payRate === null ? null : x.payRate.toFixed(2)) as string | null | undefined,
      payrollRef: pick("payrollRef", x.payrollRef) as string | null | undefined,
      licenceNumber: pick("licenceNumber", x.licenceNumber) as string | null | undefined,
      licenceExpiry: pick("licenceExpiry", x.licenceExpiry ? new Date(`${x.licenceExpiry}T00:00:00.000Z`) : null) as Date | null | undefined,
      permanentNight: pick("permanentNight", x.permanentNight) as boolean | undefined,
      allowances: pick("allowances", x.allowances) as string[] | undefined,
      notes: pick("notes", x.notes) as string | null | undefined,
    });
    try {
      let id: string;
      if (p.action === "UPDATE") {
        id = existing.get(d.phone)!.id;
        await prisma.guard.update({ where: { id }, data: fields(d) });
      } else {
        const g = await prisma.guard.create({ data: { ...fields(d), phone: d.phone, active: true, companyId: auth.companyId } });
        id = g.id;
        createdIds.push(id);
      }
      if (d.licenceNumber) await adoptLegacyLicence(auth.companyId, id, d.licenceNumber, d.licenceExpiry ? new Date(`${d.licenceExpiry}T00:00:00.000Z`) : null, actor);
    } catch (e) {
      failed.push({ line: r.line, name: r.name, message: e instanceof Error && /Unique/.test(e.message) ? "That mobile was added by someone else just now" : "Couldn't be saved" });
    }
  }
  await installLibrary(auth.companyId);
  const enrolled = await enrolMandatory(auth.companyId, { guardIds: createdIds });
  await auditAdmin(auth, "import.employees", { targetType: "GUARD", summary: `Imported employees: ${createdIds.length} added, ${plan.filter((p) => p.action === "UPDATE").length} updated, ${failed.length} failed`, meta: { created: createdIds.length, failed: failed.length, skipped: counts.skip } });
  return NextResponse.json({
    created: createdIds.length,
    updated: plan.filter((p) => p.action === "UPDATE").length - failed.filter((f) => existing.has(rows.find((r) => r.line === f.line)?.data?.phone ?? "")).length,
    skipped: counts.skip,
    errors: counts.error,
    failed,
    trainingAssigned: enrolled,
  });
}
