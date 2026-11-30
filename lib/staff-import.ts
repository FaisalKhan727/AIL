// Bulk staff import: column names, the template, and row validation. Pure,
// so the browser can preview a file and the server can check it again with
// the same rules.

import { normalisePhone } from "@/lib/phone";
import { todayIn } from "@/lib/date";
import type { AllowanceRule } from "@/lib/payroll";

export const STAFF_COLUMNS = [
  { key: "firstName", label: "First name", required: true, aliases: ["first", "given name", "firstname"] },
  { key: "lastName", label: "Last name", required: true, aliases: ["surname", "last", "family name", "lastname"] },
  { key: "phone", label: "Mobile", required: true, aliases: ["phone", "mobile number", "mobile phone", "phone number", "cell"] },
  { key: "email", label: "Email", required: false, aliases: ["email address", "e-mail"] },
  { key: "employmentType", label: "Employment", required: false, aliases: ["employment type", "type", "employment status"] },
  { key: "payRate", label: "Base pay rate", required: false, aliases: ["pay rate", "hourly rate", "rate", "payrate", "base rate"] },
  { key: "payrollRef", label: "Payroll ID", required: false, aliases: ["employee id", "employee code", "payroll ref", "payrollref", "payroll id"] },
  { key: "licenceNumber", label: "Licence number", required: false, aliases: ["licence", "license number", "license", "security licence", "licencenumber"] },
  { key: "licenceExpiry", label: "Licence expiry", required: false, aliases: ["licence expiry date", "license expiry", "expiry", "licenceexpiry"] },
  { key: "permanentNight", label: "Permanent night", required: false, aliases: ["permanent night worker", "permanentnight"] },
  { key: "allowances", label: "Allowances", required: false, aliases: ["standing allowances"] },
  { key: "notes", label: "Notes", required: false, aliases: ["note", "comments"] },
] as const;
export type StaffKey = (typeof STAFF_COLUMNS)[number]["key"];

export interface StaffRow {
  firstName: string;
  lastName: string;
  phone: string; // E.164
  email: string | null;
  employmentType: "CASUAL" | "PART_TIME" | "FULL_TIME";
  payRate: number | null;
  payrollRef: string | null;
  licenceNumber: string | null;
  licenceExpiry: string | null; // yyyy-MM-dd
  permanentNight: boolean;
  allowances: string[]; // codes
  notes: string | null;
}

export interface CheckedRow {
  line: number; // spreadsheet row number (header is row 1)
  name: string;
  data: StaffRow | null;
  errors: string[];
  warnings: string[];
}

const norm = (h: string) => h.toLowerCase().replace(/[*_]/g, " ").replace(/\s+/g, " ").trim();
const HEADER: Record<string, StaffKey> = {};
for (const c of STAFF_COLUMNS) {
  HEADER[norm(c.label)] = c.key;
  HEADER[norm(c.key)] = c.key;
  for (const a of c.aliases) HEADER[norm(a)] = c.key;
}

/** Which of our columns each header in the file maps to (unknown headers are ignored). */
export function mapHeaders(headers: string[]): { map: Record<string, StaffKey>; missing: string[]; ignored: string[] } {
  const map: Record<string, StaffKey> = {};
  const ignored: string[] = [];
  for (const h of headers) {
    const k = HEADER[norm(h)];
    if (k && !Object.values(map).includes(k)) map[h] = k;
    else if (h.trim()) ignored.push(h);
  }
  const have = new Set(Object.values(map));
  const missing = STAFF_COLUMNS.filter((c) => c.required && !have.has(c.key)).map((c) => c.label);
  return { map, missing, ignored };
}

const yes = (v: string) => /^(y|yes|true|1|x)$/i.test(v.trim());

/** dd/mm/yyyy, d/m/yy, yyyy-mm-dd or an Excel date serial → yyyy-MM-dd. */
export function parseDate(v: string): string | null {
  const s = v.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) [d, mo, y] = [+m[1], +m[2], m[3].length === 2 ? 2000 + +m[3] : +m[3]];
  else if (/^\d{5}$/.test(s)) {
    const dt = new Date(Date.UTC(1899, 11, 30) + +s * 86_400_000); // Excel serial
    return dt.toISOString().slice(0, 10);
  } else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

function employment(v: string): StaffRow["employmentType"] | null {
  const s = v.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (!s || s === "casual") return "CASUAL";
  if (s === "parttime" || s === "pt") return "PART_TIME";
  if (s === "fulltime" || s === "ft" || s === "permanent") return "FULL_TIME";
  return null;
}

/**
 * Validate rows from a file. `records` are objects keyed by the file's own
 * headers. Duplicate mobiles inside the file are errors on the later rows.
 */
export function checkStaffRows(records: Record<string, unknown>[], headerMap: Record<string, StaffKey>, allowances: AllowanceRule[]): CheckedRow[] {
  const seen = new Map<string, number>();
  const byName = new Map(allowances.map((a) => [norm(a.name).replace(/ allowance$/, ""), a]));
  const byCode = new Map(allowances.map((a) => [a.code, a]));
  return records.map((rec, i) => {
    const v = {} as Record<StaffKey, string>;
    for (const [h, k] of Object.entries(headerMap)) v[k] = rec[h] == null ? "" : String(rec[h]).trim();
    const errors: string[] = [];
    const warnings: string[] = [];
    const line = i + 2;
    const name = `${v.firstName ?? ""} ${v.lastName ?? ""}`.trim() || `Row ${line}`;

    if (!v.firstName) errors.push("First name is missing");
    if (!v.lastName) errors.push("Last name is missing");
    const phone = v.phone ? normalisePhone(v.phone) : null;
    if (!v.phone) errors.push("Mobile is missing");
    else if (!phone) errors.push(`Mobile "${v.phone}" isn't a valid number (use 04xx xxx xxx or +61…)`);
    else if (seen.has(phone)) errors.push(`Same mobile as row ${seen.get(phone)}`);
    else seen.set(phone, line);

    const email = v.email || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push(`Email "${email}" doesn't look right`);
    const emp = employment(v.employmentType ?? "");
    if (!emp) errors.push(`Employment "${v.employmentType}" should be Casual, Part-time or Full-time`);
    let payRate: number | null = null;
    if (v.payRate) {
      const n = Number(v.payRate.replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n) || n < 0 || n > 500) errors.push(`Pay rate "${v.payRate}" isn't a valid hourly rate`);
      else payRate = Math.round(n * 100) / 100;
    } else warnings.push("No pay rate: they can't be paid until one is set");
    let licenceExpiry: string | null = null;
    if (v.licenceExpiry) {
      licenceExpiry = parseDate(v.licenceExpiry);
      if (!licenceExpiry) errors.push(`Licence expiry "${v.licenceExpiry}" isn't a date (use dd/mm/yyyy)`);
      else if (licenceExpiry < todayIn()) warnings.push("Licence has expired");
    }
    if (!v.licenceNumber) warnings.push("No licence number");
    const codes: string[] = [];
    for (const part of (v.allowances ?? "").split(/[;,|]/).map((x) => x.trim()).filter(Boolean)) {
      const a = byCode.get(part.toUpperCase().replace(/[^A-Z0-9]+/g, "_")) ?? byName.get(norm(part).replace(/ allowance$/, ""));
      if (!a) errors.push(`Unknown allowance "${part}"`);
      else if (a.unit !== "HOUR" && a.unit !== "SHIFT" && a.unit !== "WEEK") errors.push(`${a.name} is claimed on timesheets, not set on staff`);
      else if (!codes.includes(a.code)) codes.push(a.code);
    }

    return {
      line,
      name,
      errors,
      warnings,
      data: errors.length
        ? null
        : {
            firstName: v.firstName,
            lastName: v.lastName,
            phone: phone!,
            email,
            employmentType: emp!,
            payRate,
            payrollRef: v.payrollRef || null,
            licenceNumber: v.licenceNumber || null,
            licenceExpiry,
            permanentNight: v.permanentNight ? yes(v.permanentNight) : false,
            allowances: codes,
            notes: v.notes || null,
          },
    };
  });
}

/** Header row plus two example rows. */
export function templateRows(): string[][] {
  return [
    STAFF_COLUMNS.map((c) => c.label),
    ["Jane", "Citizen", "0412 345 678", "jane@example.com", "Casual", "28.42", "E0101", "123-456-78S", "31/12/2027", "No", "First aid", ""],
    ["Sam", "Nguyen", "0423 456 789", "", "Full-time", "29.73", "E0102", "234-567-89S", "30/06/2028", "Yes", "", "Night supervisor"],
  ];
}
