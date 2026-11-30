import { NextResponse } from "next/server";
import { jsonError, requireAdmin } from "@/lib/api";
import { PRESETS, daysBetween, localDate, presetRange, type Preset } from "@/lib/profitability";
import { getPaySettings } from "@/lib/server/payroll";
import { profitabilityReport } from "@/lib/server/profitability";
import { withLogging } from "@/lib/log";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

// Profitability for local dates start..end (inclusive), or a preset
// (?preset=this_month) resolved in the company's time zone: labour cost from
// the award engine, revenue from bill rates, by client, location, employee
// and week, beside invoiced revenue and paid payroll.
async function get(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = new URL(req.url).searchParams;
  let start = q.get("start") ?? "", end = q.get("end") ?? "";
  const preset = q.get("preset");
  if (preset) {
    if (!(PRESETS as readonly string[]).includes(preset)) return jsonError(`preset is one of ${PRESETS.join(", ")}`);
    ({ start, end } = presetRange(preset as Preset, localDate(new Date(), (await getPaySettings(auth.companyId)).tz)));
  }
  if (!YMD.test(start) || !YMD.test(end) || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) return jsonError("Give start and end as yyyy-mm-dd.");
  if (end < start) return jsonError("The range ends before it starts.");
  if (daysBetween(start, end) > 400) return jsonError("Choose a range of up to 13 months.");
  return NextResponse.json(await profitabilityReport(auth.companyId, start, end));
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const GET = withLogging("/api/reports/profitability", get);
