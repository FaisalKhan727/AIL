// Client billing rules for static guarding, quotes and the invoice template.
// Pure: no database, no network, so it is shared by the API, the template
// editor's live preview and the unit tests.
import { toZonedTime } from "date-fns-tz";
import { holidayFrom, weekKey } from "@/lib/payroll";

export const RATE_TYPES = ["ORDINARY", "NIGHT", "SATURDAY", "SUNDAY", "PUBLIC_HOLIDAY"] as const;
export type RateType = (typeof RATE_TYPES)[number];

export const RATE_LABEL: Record<RateType, string> = {
  ORDINARY: "Ordinary",
  NIGHT: "Night",
  SATURDAY: "Saturday",
  SUNDAY: "Sunday",
  PUBLIC_HOLIDAY: "Public holiday",
};

/** A site's bill rates in $/guard-hour ex GST. Only `base` is required to bill. */
export interface SiteRates {
  base: number | null;
  saturday?: number | null;
  sunday?: number | null;
  publicHoliday?: number | null;
  night?: number | null;
}

export interface NightWindow { start: string; end: string } // HH:mm local
export const DEFAULT_NIGHT: NightWindow = { start: "18:00", end: "06:00" };

const MIN = 60_000;
const cents = (n: number) => Math.round(n * 100) / 100;
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

function inNight(localMinutes: number, startM: number, endM: number): boolean {
  if (startM === endM) return false;
  return startM < endM ? localMinutes >= startM && localMinutes < endM : localMinutes >= startM || localMinutes < endM;
}

const rateOf = (r: SiteRates, t: RateType): number | null => {
  const v = t === "ORDINARY" ? r.base : t === "NIGHT" ? r.night : t === "SATURDAY" ? r.saturday : t === "SUNDAY" ? r.sunday : r.publicHoliday;
  return v === null || v === undefined || !Number.isFinite(v) ? null : v;
};

/**
 * Which rate applies to a moment. The most specific applicable class that
 * has a rate set wins, in the order public holiday, Sunday, Saturday, night;
 * anything else (or a class with no rate entered) bills at the base rate.
 * So a public holiday falling on a Sunday bills at the Sunday rate when the
 * site has no public holiday rate, and Saturday night without a Saturday
 * rate bills at the night rate.
 */
export function rateTypeFor(flags: { holiday: boolean; dow: number; night: boolean }, rates: SiteRates): RateType {
  const applicable: RateType[] = [];
  if (flags.holiday) applicable.push("PUBLIC_HOLIDAY");
  if (flags.dow === 0) applicable.push("SUNDAY");
  if (flags.dow === 6) applicable.push("SATURDAY");
  if (flags.night) applicable.push("NIGHT");
  return applicable.find((t) => rateOf(rates, t) !== null) ?? "ORDINARY";
}

export interface BillPiece { date: string; rateType: RateType; minutes: number }

/**
 * Split worked time into rate pieces on a 30-minute UTC grid (every local
 * hour and half hour in Australian time zones), merging neighbours with the
 * same local date and rate type, then take the unpaid break out pro rata.
 */
/** Same holiday rules as pay: company-wide, the location's state, and part-day start times. */
function isHolidayAt(holidays: Set<string>, date: string, state: string | null | undefined, minuteOfDay: number) {
  const from = holidayFrom(holidays, date, state);
  return from !== null && minuteOfDay >= from;
}

export function splitBillable(
  shift: { start: Date; end: Date; breakMins: number; state?: string | null },
  rates: SiteRates,
  holidays: Set<string>,
  tz: string,
  night: NightWindow = DEFAULT_NIGHT,
): BillPiece[] {
  const out: BillPiece[] = [];
  const startMs = shift.start.getTime();
  const endMs = shift.end.getTime();
  if (endMs <= startMs) return out;
  const ns = hhmm(night.start);
  const ne = hhmm(night.end);
  const GRID = 30 * MIN;
  let t = startMs;
  while (t < endMs) {
    const next = Math.min(endMs, (Math.floor(t / GRID) + 1) * GRID);
    const local = toZonedTime(new Date(t), tz);
    const date = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`;
    const rateType = rateTypeFor({ holiday: isHolidayAt(holidays, date, shift.state, local.getHours() * 60 + local.getMinutes()), dow: local.getDay(), night: inNight(local.getHours() * 60 + local.getMinutes(), ns, ne) }, rates);
    const minutes = (next - t) / MIN;
    const prev = out[out.length - 1];
    if (prev && prev.date === date && prev.rateType === rateType) prev.minutes += minutes;
    else out.push({ date, rateType, minutes });
    t = next;
  }
  const total = out.reduce((n, p) => n + p.minutes, 0);
  const brk = Math.min(Math.max(0, shift.breakMins), total);
  if (!brk) return out.map((p) => ({ ...p, minutes: Math.round(p.minutes) }));
  let remaining = brk;
  return out
    .map((p, i) => {
      const share = i === out.length - 1 ? remaining : Math.min(remaining, Math.round((p.minutes / total) * brk));
      remaining -= share;
      return { ...p, minutes: Math.round(p.minutes - share) };
    })
    .filter((p) => p.minutes > 0);
}

export interface PricedPart { rateType: RateType; minutes: number; hours: number; rate: number; amount: number }

/** Bill one shift: minutes per rate type (across midnight), priced. */
export function priceShift(
  shift: { start: Date; end: Date; breakMins: number; state?: string | null },
  rates: SiteRates,
  holidays: Set<string>,
  tz: string,
  night: NightWindow = DEFAULT_NIGHT,
): PricedPart[] {
  if (rates.base === null || rates.base === undefined) return [];
  const by = new Map<RateType, number>();
  for (const p of splitBillable(shift, rates, holidays, tz, night)) by.set(p.rateType, (by.get(p.rateType) ?? 0) + p.minutes);
  return RATE_TYPES.filter((t) => by.has(t)).map((t) => {
    const minutes = by.get(t)!;
    const hours = cents(minutes / 60);
    const rate = rateOf(rates, t) ?? rates.base!;
    return { rateType: t, minutes, hours, rate, amount: cents(hours * rate) };
  });
}

/** A billable shift as the API hands it to the invoice builder. */
export interface BillableShift {
  id: string;
  date: string; // local yyyy-MM-dd of the start
  startTime: string;
  endTime: string;
  siteName: string;
  guardName: string;
  role: string | null;
  parts: PricedPart[];
  hours: number;
  amount: number;
}

export type InvoiceDetail = "PER_SHIFT" | "WEEKLY_SUMMARY";

export interface DraftLine {
  description: string;
  quantity: number;
  unitPrice: number;
  shiftId: string | null;
  serviceDate: string | null; // yyyy-MM-dd
  siteName: string | null;
  guardName: string | null;
  startTime: string | null;
  endTime: string | null;
  rateType: RateType | null;
}

export const dmy = (ymd: string) => ymd.split("-").reverse().join("/");

/**
 * Invoice lines for static guarding. PER_SHIFT: one line per shift and rate
 * type (a Friday night into Saturday is two lines when the site has a
 * Saturday rate). WEEKLY_SUMMARY: one line per site, rate type and week
 * (Monday start), hours summed in minutes before rounding.
 */
export function staticGuardLines(shifts: BillableShift[], mode: InvoiceDetail): DraftLine[] {
  const sorted = [...shifts].sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime) || a.siteName.localeCompare(b.siteName));
  if (mode === "PER_SHIFT") {
    return sorted.flatMap((s) =>
      s.parts.map((p) => ({
        // Complete on its own for accounting exports; the invoice renderer
        // rebuilds it around the template's columns.
        description: `${dmy(s.date)} — ${s.siteName}, ${s.startTime}–${s.endTime}${s.role ? `, ${s.role}` : ""} (${s.guardName}) · ${RATE_LABEL[p.rateType]} rate`,
        quantity: p.hours,
        unitPrice: p.rate,
        shiftId: s.id,
        serviceDate: s.date,
        siteName: s.siteName,
        guardName: s.guardName,
        startTime: s.startTime,
        endTime: s.endTime,
        rateType: p.rateType,
      })),
    );
  }
  const groups = new Map<string, { week: string; siteName: string; rateType: RateType; rate: number; minutes: number }>();
  for (const s of sorted) {
    const week = weekKey(s.date);
    for (const p of s.parts) {
      const k = `${week}|${s.siteName}|${p.rateType}|${p.rate}`;
      const g = groups.get(k) ?? { week, siteName: s.siteName, rateType: p.rateType, rate: p.rate, minutes: 0 };
      g.minutes += p.minutes;
      groups.set(k, g);
    }
  }
  const order = (t: RateType) => RATE_TYPES.indexOf(t);
  return Array.from(groups.values())
    .sort((a, b) => a.week.localeCompare(b.week) || a.siteName.localeCompare(b.siteName) || order(a.rateType) - order(b.rateType))
    .map((g) => ({
      description: `Static guarding · ${g.siteName} · ${RATE_LABEL[g.rateType]} rate · week commencing ${dmy(g.week)}`,
      quantity: cents(g.minutes / 60),
      unitPrice: g.rate,
      shiftId: null,
      serviceDate: g.week,
      siteName: g.siteName,
      guardName: null,
      startTime: null,
      endTime: null,
      rateType: g.rateType,
    }));
}

// ---------------------------------------------------------------------------
// Numbering
// ---------------------------------------------------------------------------

/** The next number: never reuses one (last + 1), but honours a higher configured start. */
export function nextNumber(lastUsed: number | null | undefined, configuredNext: number | null | undefined, floor = 1000): number {
  const after = (lastUsed ?? floor) + 1;
  return configuredNext && Number.isInteger(configuredNext) && configuredNext > after ? configuredNext : after;
}

export function docLabel(prefix: string | null | undefined, n: number): string {
  const p = (prefix ?? "").trim();
  const num = String(n).padStart(4, "0");
  return p ? `${p}-${num}` : num;
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------

export const QUOTE_UNITS = ["hour", "shift", "week", "month", "each"] as const;
export type QuoteUnit = (typeof QUOTE_UNITS)[number];

export interface QuoteLineInput { description: string; quantity: number; unit: string; rate: number; rateType?: string | null }

/**
 * Quote totals ex and inc GST. With estimated weekly hours, also an estimated
 * weekly cost: hourly lines that set a rate type are taken at the ordinary
 * rate × the weekly hours (the client sees a guide price, not a commitment).
 */
export function quoteTotals(lines: QuoteLineInput[], gstRate: number, weeklyHours?: number | null) {
  const subtotal = cents(lines.reduce((n, l) => n + cents(l.quantity * l.rate), 0));
  const gst = cents((subtotal * gstRate) / 100);
  let weekly: { hours: number; rate: number; subtotal: number; gst: number; total: number } | null = null;
  const ordinary = lines.find((l) => l.unit === "hour" && (l.rateType ?? "ORDINARY") === "ORDINARY") ?? lines.find((l) => l.unit === "hour");
  if (weeklyHours && weeklyHours > 0 && ordinary) {
    const ws = cents(weeklyHours * ordinary.rate);
    const wg = cents((ws * gstRate) / 100);
    weekly = { hours: weeklyHours, rate: ordinary.rate, subtotal: ws, gst: wg, total: cents(ws + wg) };
  }
  return { subtotal, gst, total: cents(subtotal + gst), weekly };
}

/** A sent quote reads as EXPIRED once its valid-until day (local) has passed. */
export function quoteDisplayStatus(q: { status: string; validUntil: Date | string }, today: string): string {
  const until = (typeof q.validUntil === "string" ? q.validUntil : q.validUntil.toISOString()).slice(0, 10);
  if ((q.status === "SENT" || q.status === "DRAFT") && until < today) return "EXPIRED";
  return q.status;
}

/** Site bill rates a converted quote sets: the first hourly line of each rate type. */
export function ratesFromQuote(lines: QuoteLineInput[]): Partial<Record<RateType, number>> {
  const out: Partial<Record<RateType, number>> = {};
  for (const l of lines) {
    if (l.unit !== "hour") continue;
    const t = (RATE_TYPES as readonly string[]).includes(l.rateType ?? "") ? (l.rateType as RateType) : null;
    if (t && out[t] === undefined) out[t] = l.rate;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Invoice template
// ---------------------------------------------------------------------------

export const TEMPLATE_COLUMNS = ["date", "site", "guard", "times", "hours", "rate"] as const;
export type TemplateColumn = (typeof TEMPLATE_COLUMNS)[number];
export const COLUMN_LABEL: Record<TemplateColumn, string> = { date: "Date", site: "Site", guard: "Guard", times: "Times", hours: "Hours", rate: "Rate" };

export interface InvoiceTemplate {
  accent: string; // #rrggbb
  columns: Record<TemplateColumn, boolean>;
  headerText: string;
  footerText: string;
  paymentTermsText: string;
  invoicePrefix: string;
  quotePrefix: string;
  quoteTerms: string;
  nightStart: string;
  nightEnd: string;
}

export const DEFAULT_TEMPLATE: InvoiceTemplate = {
  accent: "#1e293b",
  columns: { date: true, site: true, guard: true, times: true, hours: true, rate: true },
  headerText: "",
  footerText: "",
  paymentTermsText: "",
  invoicePrefix: "INV",
  quotePrefix: "Q",
  quoteTerms: "",
  nightStart: DEFAULT_NIGHT.start,
  nightEnd: DEFAULT_NIGHT.end,
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PREFIX = /^[A-Za-z0-9]{0,8}$/;

export function normaliseTemplate(raw: unknown): InvoiceTemplate {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, max: number, d: string) => (typeof v === "string" ? v.slice(0, max) : d);
  const cols = (r.columns && typeof r.columns === "object" ? r.columns : {}) as Record<string, unknown>;
  return {
    accent: typeof r.accent === "string" && HEX.test(r.accent) ? r.accent : DEFAULT_TEMPLATE.accent,
    columns: Object.fromEntries(TEMPLATE_COLUMNS.map((c) => [c, typeof cols[c] === "boolean" ? cols[c] : DEFAULT_TEMPLATE.columns[c]])) as InvoiceTemplate["columns"],
    headerText: str(r.headerText, 500, ""),
    footerText: str(r.footerText, 1000, ""),
    paymentTermsText: str(r.paymentTermsText, 500, ""),
    invoicePrefix: typeof r.invoicePrefix === "string" && PREFIX.test(r.invoicePrefix) ? r.invoicePrefix : DEFAULT_TEMPLATE.invoicePrefix,
    quotePrefix: typeof r.quotePrefix === "string" && PREFIX.test(r.quotePrefix) ? r.quotePrefix : DEFAULT_TEMPLATE.quotePrefix,
    quoteTerms: str(r.quoteTerms, 3000, ""),
    nightStart: typeof r.nightStart === "string" && TIME.test(r.nightStart) ? r.nightStart : DEFAULT_TEMPLATE.nightStart,
    nightEnd: typeof r.nightEnd === "string" && TIME.test(r.nightEnd) ? r.nightEnd : DEFAULT_TEMPLATE.nightEnd,
  };
}

export const LOGO_MAX_BYTES = 200_000;
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Accepts a base64 PNG, JPEG or WebP data URL up to LOGO_MAX_BYTES decoded. Returns an error message or null. */
export function logoError(dataUrl: string): string | null {
  const m = /^data:([a-z/]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) return "The logo must be a PNG, JPEG or WebP image.";
  if (!LOGO_TYPES.includes(m[1])) return "The logo must be a PNG, JPEG or WebP image.";
  const bytes = Math.floor((m[2].length * 3) / 4) - (m[2].endsWith("==") ? 2 : m[2].endsWith("=") ? 1 : 0);
  if (bytes > LOGO_MAX_BYTES) return `The logo is ${Math.round(bytes / 1000)} KB; keep it under ${LOGO_MAX_BYTES / 1000} KB.`;
  // Check the bytes match the claimed type (magic numbers).
  const head = m[2].slice(0, 16);
  const ok = m[1] === "image/png" ? head.startsWith("iVBORw0KGgo") : m[1] === "image/jpeg" ? head.startsWith("/9j/") : head.startsWith("UklGR");
  return ok ? null : "That file isn't the image type it claims to be.";
}

/** Company details printed on tax invoices and quotes. */
export interface CompanyProfile {
  tradingName: string;
  legalName: string;
  abn: string;
  address: string;
  phone: string;
  email: string;
  accountName: string;
  bsb: string;
  accountNumber: string;
  payId: string;
}

export const PROFILE_KEYS: Record<keyof CompanyProfile, string> = {
  tradingName: "company_name",
  legalName: "company_legal_name",
  abn: "company_abn",
  address: "company_address",
  phone: "company_phone",
  email: "company_email",
  accountName: "payment_account_name",
  bsb: "payment_bsb",
  accountNumber: "payment_account_number",
  payId: "payment_payid",
};

/** 11-digit ABN with the ATO checksum (weights 10,1,3,…,19; subtract 1 from the first digit; sum mod 89 = 0). */
export function validAbn(abn: string): boolean {
  const d = abn.replace(/\s/g, "");
  if (!/^\d{11}$/.test(d)) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const sum = d.split("").reduce((n, c, i) => n + (Number(c) - (i === 0 ? 1 : 0)) * w[i], 0);
  return sum % 89 === 0;
}

export const formatAbn = (abn: string) => {
  const d = abn.replace(/\s/g, "");
  return /^\d{11}$/.test(d) ? `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : abn;
};

/** What's missing for a compliant tax invoice (ABN, legal name). */
export function profileGaps(p: CompanyProfile): string[] {
  const gaps: string[] = [];
  if (!p.legalName.trim() && !p.tradingName.trim()) gaps.push("legal name");
  if (!validAbn(p.abn)) gaps.push("ABN");
  return gaps;
}
