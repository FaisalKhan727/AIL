import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { nswApiConfigured } from "@/lib/licence-register";
import { auditAdmin } from "@/lib/server/audit";
import { forgetMfa, mfaEnabled } from "@/lib/server/mfa";
import { AUTO_APPROVE_KEY, INVOICE_REQUIRES_APPROVAL_KEY, SECTIONS_KEY, SHOW_LICENCE_NUMBERS_KEY, validatePortalSetting } from "@/lib/client-timesheets";

/** Client portal and client timesheet approval settings (owner only). */
const CLIENT_PORTAL_KEYS = [SECTIONS_KEY, SHOW_LICENCE_NUMBERS_KEY, AUTO_APPROVE_KEY, INVOICE_REQUIRES_APPROVAL_KEY];

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const rows = await prisma.setting.findMany({ where: { companyId: auth.companyId } });
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  const sid = process.env.TWILIO_ACCOUNT_SID || "";
  const from = process.env.TWILIO_FROM_NUMBER || "";
  const masked = sid ? `${sid.slice(0, 6)}…${sid.slice(-4)}` : "";
  const configured = Boolean(sid && process.env.TWILIO_AUTH_TOKEN && from);
  return NextResponse.json({
    settings: map,
    sms: {
      configured,
      twilioSidMasked: masked,
      twilioFromNumber: from,
    },
    compliance: {
      nswApi: nswApiConfigured(),
      reminderJob: Boolean(process.env.CRON_SECRET),
    },
  });
}

const updateSchema = z.record(z.string(), z.string().max(4000));

// Keys this endpoint may write. Pay rules, accounting, alarm contacts and the
// rest have their own endpoints with their own checks; anything else sent
// here (the page posts back everything it loaded) is ignored.
const EDITABLE = new Set(["company_name", "timezone", "compliance_block", "compliance_reminders", "sms_template_roster", "sms_template_reply_summary", "sms_template_unparsed", "open_shift_approval", "geofence_mode", "attendance_alerts", "late_grace_mins", "attendance_alert_phones", "home_state", "cover_mode", "cover_offer_count", "module_security", "client_portal_show_names", "staff_direct_messages", "require_mfa", ...CLIENT_PORTAL_KEYS]);
/** Changing these affects pay and legal compliance, so only an owner can. */
const OWNER_ONLY = new Set(["timezone", "compliance_block", "geofence_mode", "home_state", "module_security", "client_portal_show_names", "require_mfa", ...CLIENT_PORTAL_KEYS]);

const validTz = (tz: string) => { try { new Intl.DateTimeFormat("en-AU", { timeZone: tz }); return true; } catch { return false; } };

export async function PATCH(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const body = await req.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());
  const current = new Map((await prisma.setting.findMany({ where: { companyId: auth.companyId } })).map((s) => [s.key, s.value]));
  const entries = Object.entries(parsed.data).filter(([k, v]) => EDITABLE.has(k) && current.get(k) !== v);
  for (const [k, v] of entries) {
    if (OWNER_ONLY.has(k) && auth.role !== "OWNER") return jsonError(k === "client_portal_show_names" || CLIENT_PORTAL_KEYS.includes(k) ? "Only an owner can change what clients see in the client portal." : "Only an owner can change the timezone, compliance blocking or the clock-in location rule.", 403);
    if (k === "require_mfa") {
      const block = await requireMfaProblem(auth, v);
      if (block) return jsonError(block, 400);
    }
    const portalProblem = validatePortalSetting(k, v);
    if (portalProblem) return jsonError(portalProblem, 400);
    if (k === "client_portal_show_names" && v !== "true" && v !== "false") return jsonError("Showing guard names to clients must be on or off.", 400);
    if (k === "timezone" && !validTz(v)) return jsonError(`"${v}" isn't a timezone. Use one like Australia/Melbourne.`, 400);
    if (k === "company_name" && !v.trim()) return jsonError("Company name can't be empty.", 400);
    if (k === "open_shift_approval" && v !== "true" && v !== "false") return jsonError("Open shift approval must be on or off.", 400);
    if (k === "geofence_mode" && !["off", "flag", "block"].includes(v)) return jsonError("Clock-in location check must be off, flag or block.", 400);
    if (k === "module_security" && v !== "true" && v !== "false") return jsonError("Security operations must be on or off.", 400);
    if (k === "cover_mode" && v !== "manual" && v !== "offer") return jsonError("Cover must be manual or offer.", 400);
    if (k === "cover_offer_count" && !(/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 10)) return jsonError("Offer to 1 to 10 people.", 400);
    if (k === "home_state" && !["VIC", "NSW", "QLD", "SA", "WA", "TAS", "ACT", "NT"].includes(v)) return jsonError("Choose a state or territory.", 400);
    if (k === "attendance_alert_phones") {
      const list = v.split(",").map((p) => p.trim()).filter(Boolean);
      if (list.length > 10) return jsonError("Up to 10 numbers for attendance alerts.", 400);
      for (const p of list) if (!/^\+61\d{9}$/.test(p)) return jsonError(`"${p}" isn't a mobile number in +61 format.`, 400);
    }
    if (k === "staff_direct_messages" && v !== "true" && v !== "false") return jsonError("Staff direct messages must be on or off.", 400);
    if (k === "attendance_alerts" && v !== "true" && v !== "false") return jsonError("Attendance alerts must be on or off.", 400);
    if (k === "late_grace_mins" && !(/^\d+$/.test(v) && Number(v) >= 0 && Number(v) <= 120)) return jsonError("Grace period must be 0 to 120 minutes.", 400);
  }
  for (const [key, value] of entries) {
    await prisma.setting.upsert({
      where: { companyId_key: { companyId: auth.companyId, key } },
      update: { value },
      create: { companyId: auth.companyId, key, value },
    });
  }
  await settingsChanged(auth, entries.map(([k]) => k));
  return NextResponse.json({ ok: true, updated: entries.length });
}

// ---- Platform: two-step sign-in policy and audit
async function requireMfaProblem(auth: { userId: string }, v: string): Promise<string | null> {
  if (v !== "true" && v !== "false") return "Requiring two-step sign-in must be on or off.";
  // Turning it on without being enrolled would lock the owner out mid-session.
  if (v === "true" && !(await mfaEnabled("ADMIN", auth.userId))) return "Turn on two-step sign-in for your own account first.";
  return null;
}

/** Records which keys changed (not their values: templates and phone numbers stay out of the log). */
async function settingsChanged(auth: Parameters<typeof auditAdmin>[0], keys: string[]) {
  if (!keys.length) return;
  if (keys.includes("require_mfa")) forgetMfa();
  await auditAdmin(auth, "settings.updated", { targetType: "SETTINGS", summary: `Changed ${keys.join(", ")}`, meta: { keys } });
}
