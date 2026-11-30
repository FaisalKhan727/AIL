// Setup progress from real records: the Help page's getting-started list and
// the guided /welcome checklist for new companies share these counts.
import { prisma } from "@/lib/prisma";
import { PROFILE_KEYS, validAbn } from "@/lib/billing";
import { LOGO_KEY } from "@/lib/server/documents";

/** Same test as the Settings page's SMS status (app/api/settings). */
const smsConfigured = () => Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) && process.env.SMS_MODE !== "mock";

export const ONBOARDING_ACK_KEY = "onboarding_ack"; // JSON list of steps marked as reviewed
export const ONBOARDING_DISMISSED_KEY = "onboarding_dismissed";
/** Set at self-serve sign-up: the console shows the setup banner (older companies never see it). */
export const ONBOARDING_ACTIVE_KEY = "onboarding_active";
/** Steps the owner confirms by hand (there's no record that proves a review). */
export const ACK_STEPS = ["payrules", "modules"] as const;
export type AckStep = (typeof ACK_STEPS)[number];

export interface Step {
  key: string;
  label: string;
  done: boolean;
  href: string;
  /** Extra links and guidance shown on /welcome. */
  detail?: string;
  links?: { label: string; href: string }[];
  /** Can be ticked off by hand on /welcome. */
  ack?: boolean;
  optional?: boolean;
}

async function counts(companyId: string) {
  const [sites, sitesWithCoords, guards, rosters, published, approved, payRuns, invoices, holidays, unpaidRates, admins, settings] = await Promise.all([
    prisma.site.count({ where: { companyId } }),
    prisma.site.count({ where: { companyId, latitude: { not: null }, longitude: { not: null } } }),
    prisma.guard.count({ where: { companyId } }),
    prisma.roster.count({ where: { companyId } }),
    prisma.shift.count({ where: { roster: { companyId }, publishedAt: { not: null } } }),
    prisma.shift.count({ where: { roster: { companyId }, tsStatus: "APPROVED" } }),
    prisma.payRun.count({ where: { companyId } }),
    prisma.invoice.count({ where: { companyId } }),
    prisma.publicHoliday.count({ where: { companyId } }),
    prisma.guard.count({ where: { companyId, active: true, payRate: null } }),
    prisma.adminUser.count({ where: { companyId, disabledAt: null } }),
    prisma.setting.findMany({
      where: { companyId, key: { in: [PROFILE_KEYS.legalName, PROFILE_KEYS.tradingName, PROFILE_KEYS.abn, PROFILE_KEYS.address, LOGO_KEY, ONBOARDING_ACK_KEY, ONBOARDING_DISMISSED_KEY, ONBOARDING_ACTIVE_KEY] } },
      select: { key: true, value: true },
    }),
  ]);
  const v = Object.fromEntries(settings.map((s) => [s.key, s.value]));
  let acked: string[] = [];
  try { acked = JSON.parse(v[ONBOARDING_ACK_KEY] || "[]"); } catch { /* none */ }
  return { sites, sitesWithCoords, guards, rosters, published, approved, payRuns, invoices, holidays, unpaidRates, admins, v, acked: new Set(acked) };
}

/** The Help page's getting-started checklist. */
export async function helpSteps(companyId: string): Promise<Step[]> {
  const c = await counts(companyId);
  return [
    { key: "sites", label: "Add your locations", done: c.sites > 0, href: "/sites" },
    { key: "staff", label: "Add or import your employees", done: c.guards > 0, href: "/guards" },
    { key: "rates", label: "Set every employee's pay rate", done: c.guards > 0 && c.unpaidRates === 0, href: "/guards" },
    { key: "holidays", label: "Load public holidays for your state", done: c.holidays > 0, href: "/payroll" },
    { key: "roster", label: "Build and publish a roster", done: c.rosters > 0 && c.published > 0, href: "/rosters" },
    { key: "timesheets", label: "Approve your first timesheets", done: c.approved > 0, href: "/timesheets" },
    { key: "payrun", label: "Run payroll", done: c.payRuns > 0, href: "/payroll" },
    { key: "invoice", label: "Invoice a client", done: c.invoices > 0, href: "/invoicing" },
  ];
}

export interface Welcome { steps: Step[]; done: number; total: number; dismissed: boolean; banner: boolean }

/** The guided checklist on /welcome (and the banner until it's finished or dismissed). */
export async function welcomeSteps(companyId: string): Promise<Welcome> {
  const c = await counts(companyId);
  const v = c.v;
  const missing = [
    !(v[PROFILE_KEYS.legalName] || "").trim() && "legal name",
    !validAbn(v[PROFILE_KEYS.abn] || "") && "ABN",
    !(v[PROFILE_KEYS.address] || "").trim() && "address",
    !v[LOGO_KEY] && "logo",
  ].filter(Boolean) as string[];
  const sms = smsConfigured();
  const steps: Step[] = [
    {
      key: "profile", label: "Complete your company profile", done: missing.length === 0, href: "/invoicing/template",
      detail: missing.length ? `Still needed: ${missing.join(", ")}. These appear on tax invoices and in the console.` : "Legal name, ABN, address and logo are set.",
    },
    {
      key: "location", label: "Add your first location with its map position", done: c.sitesWithCoords > 0, href: "/sites",
      detail: c.sites > 0 && c.sitesWithCoords === 0 ? "Your locations have no coordinates yet. Add them so clock-ins can be checked against the site." : "Coordinates let Vigilo check that clock-ins happen on site.",
    },
    {
      key: "employees", label: "Import or add your employees", done: c.guards > 0, href: "/guards",
      links: [{ label: "Bulk import from a spreadsheet", href: "/guards?import=1" }, { label: "Add one at a time", href: "/guards" }],
    },
    {
      key: "payrules", label: "Review your pay rules", done: c.acked.has("payrules"), href: "/payroll?tab=rules", ack: true,
      detail: "Vigilo starts from the Security Services Industry Award. Award rates change every year: check the rates, penalties and allowances against the current award and your agreements. Your company is responsible for paying correctly.",
    },
    { key: "roster", label: "Build and publish your first roster", done: c.rosters > 0 && c.published > 0, href: "/rosters" },
    {
      key: "manager", label: "Invite a manager", done: c.admins > 1, href: "/settings",
      detail: "Managers run rosters and timesheets; only owners change billing and company settings.",
    },
    {
      key: "sms", label: "Connect SMS", done: sms, href: "/settings",
      detail: sms ? "Twilio is connected: rosters and sign-in codes are texted." : "Twilio isn't configured on this server (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER), so texts are only logged.",
    },
    {
      key: "modules", label: "Choose optional modules", done: c.acked.has("modules"), href: "/settings", ack: true, optional: true,
      detail: "Alarm response, patrols and vehicles can be switched off in Settings if you don't use them.",
    },
  ];
  const done = steps.filter((s) => s.done).length;
  const dismissed = v[ONBOARDING_DISMISSED_KEY] === "true";
  return { steps, done, total: steps.length, dismissed, banner: v[ONBOARDING_ACTIVE_KEY] === "true" && !dismissed && done < steps.length };
}
