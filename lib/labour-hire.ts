// Labour hire licence checks against the state registers, and ABN checks
// against the Australian Business Register. Server-only (outbound HTTPS).
//
// What each source offers (inspected Nov 2026):
//  - VIC Labour Hire Authority: public register with a CSV export that takes
//    the same search fields as the page (licence number, ABN, name). Licence
//    numbers look like VICLHL01163. Statuses: Active, Expired, Suspended,
//    Cancelled, Cancelled at licensee's request, Refused, Renewal refused.
//  - QLD OIR: Power Pages register. A licence is current while it is on the
//    register list, whatever its expiry date shows (renewals take time); the
//    suspended and cancelled licences are separate lists. Licence numbers look
//    like LHL-02181-X7P0X. Terms allow limited business use, so checks are
//    one licence at a time, on demand or weekly, never bulk downloads.
//  - SA (CBS) and ACT (WorkSafe ACT): no machine-readable access found; the
//    app links to the register and records a manual check with evidence.
//  - ABN Lookup: JSON(P) web service; needs a free GUID (ABR_GUID).

import Papa from "papaparse";

export const LH_STATES = ["VIC", "QLD", "SA", "ACT"] as const;
export type LhState = (typeof LH_STATES)[number];

export type LhStatus = "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED" | "REFUSED" | "NOT_FOUND" | "MANUAL_REQUIRED" | "ERROR";

export interface LhResult {
  status: LhStatus;
  source: string; // human-readable: "Victorian Labour Hire Authority register"
  licenceNumber?: string;
  holder?: string;
  abn?: string;
  expiresAt?: string | null; // yyyy-MM-dd
  conditions?: string | null;
  registerStatus?: string; // the register's own wording
  url: string; // where a person can see it
  message: string;
}

export const REGISTER_URL: Record<LhState, string> = {
  VIC: "https://register.labourhireauthority.vic.gov.au/",
  QLD: "https://ols.oir.qld.gov.au/licence-register/",
  SA: "https://secure.cbs.sa.gov.au/OccLicPubReg/index.php",
  ACT: "https://www.portal.worksafe.act.gov.au/s/labour-hire-register",
};

export const LICENCE_FORMAT: Partial<Record<LhState, RegExp>> = {
  VIC: /^VICLHL\d{5}$/i,
  QLD: /^LHL-\d{5}-[A-Z0-9]{5}$/i,
};

const digits = (s: string) => s.replace(/\D/g, "");
const dmyToIso = (s: string | undefined) => {
  const m = (s ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
};
const UA = "Vigilo compliance check (+https://vigilo.app)";

export function mapVicStatus(s: string): LhStatus {
  const v = s.trim().toLowerCase();
  if (v === "active") return "ACTIVE";
  if (v === "expired") return "EXPIRED";
  if (v.startsWith("suspend")) return "SUSPENDED";
  if (v.startsWith("cancel")) return "CANCELLED";
  if (v.includes("refused")) return "REFUSED";
  return "ERROR";
}

/** Parse the VIC register CSV export (two preamble lines, then a header row). */
export function parseVicCsv(text: string) {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^"?Licence number"?,/i.test(l));
  if (start < 0) return [];
  const rows = Papa.parse<Record<string, string>>(lines.slice(start).join("\n"), { header: true, skipEmptyLines: true }).data;
  return rows.map((r) => ({
    licenceNumber: (r["Licence number"] ?? "").trim(),
    status: (r["Licence status"] ?? "").trim(),
    holder: (r["Licence holder / Applicant name"] ?? "").trim(),
    granted: dmyToIso(r["Date granted"]),
    expires: dmyToIso(r["Expiry date"]),
    abn: digits(r["ABN"] ?? ""),
    conditions: (r["Conditions"] ?? "").trim(),
  }));
}

/** Pick the row that answers "is this business licensed": exact licence number, else an Active row for the ABN, else the newest. */
export function pickVicRow(rows: ReturnType<typeof parseVicCsv>, q: { licenceNumber?: string; abn?: string }) {
  if (q.licenceNumber) return rows.find((r) => r.licenceNumber.toUpperCase() === q.licenceNumber!.toUpperCase()) ?? null;
  const abn = q.abn ? digits(q.abn) : "";
  const mine = rows.filter((r) => r.abn === abn);
  return mine.find((r) => mapVicStatus(r.status) === "ACTIVE") ?? mine[0] ?? null;
}

export async function checkVic(q: { licenceNumber?: string; abn?: string }, f: typeof fetch = fetch): Promise<LhResult> {
  const base = { source: "Victorian Labour Hire Authority register", url: REGISTER_URL.VIC };
  if (!q.licenceNumber && !q.abn) return { ...base, status: "ERROR", message: "Add the licence number or ABN to check." };
  const by = q.licenceNumber ? "LicenceNumber" : "Abn";
  const body = {
    Name: "", Abn: q.licenceNumber ? "" : digits(q.abn!), Acn: "", SuburbOrPostcode: "", LicenceNumber: q.licenceNumber ?? "",
    SoundsLike: "False", Summary: "", SearchBy: by, SortOrder: "IssuedDate_Desc",
    chkForce: "True", chkCancelled: "True", chkRefused: "True", chkSuspended: "True", chkExpired: "True", HideInforce: "False",
  };
  const res = await f("https://register.labourhireauthority.vic.gov.au/LhSearch/ExtractToCSV", {
    method: "POST", headers: { "content-type": "application/json", "user-agent": UA }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return { ...base, status: "ERROR", message: `The register didn't answer (HTTP ${res.status}). Try again later.` };
  const rows = parseVicCsv(await res.text());
  const row = pickVicRow(rows, q);
  if (!row) return { ...base, status: "NOT_FOUND", message: `No licence found for ${q.licenceNumber ?? `ABN ${q.abn}`}.` };
  const status = mapVicStatus(row.status);
  return {
    ...base, status, licenceNumber: row.licenceNumber, holder: row.holder, abn: row.abn, expiresAt: row.expires, conditions: row.conditions === "Yes" ? "Has conditions (see register)" : null,
    registerStatus: row.status, message: `${row.holder}: ${row.status}${row.expires ? `, expires ${row.expires.split("-").reverse().join("/")}` : ""}.`,
  };
}

// ---------------------------------------------------------------------------
// Queensland (Power Pages entity grid)
// ---------------------------------------------------------------------------

class Jar {
  private c = new Map<string, string>();
  take(res: Response) {
    const raw = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    for (const line of raw) { const [kv] = line.split(";"); const i = kv.indexOf("="); if (i > 0) this.c.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
  }
  header() { return Array.from(this.c, ([k, v]) => `${k}=${v}`).join("; "); }
}

interface GridRecord { Id?: string; Attributes?: { Name: string; Value?: unknown; DisplayValue?: unknown }[] }

export function qldRecordFields(r: GridRecord) {
  // Some attributes come back prefixed with a link alias (a_<hex>.sab_expirydate).
  const get = (n: string) => { const a = r.Attributes?.find((x) => x.Name === n || x.Name.endsWith(`.${n}`)); const v = a?.DisplayValue ?? a?.Value; return v == null ? "" : String(v); };
  const exp = get("sab_expirydate");
  return {
    licenceNumber: get("sab_licenceid"),
    holder: get("sab_publiclistofapplicants") || get("sab_businessname"),
    tradingName: get("sab_primarytradingname"),
    expires: dmyToIso(exp),
    conditions: get("sab_hasconditions"),
  };
}

async function qldSearch(listPath: string, search: string, f: typeof fetch): Promise<GridRecord[]> {
  const origin = "https://ols.oir.qld.gov.au";
  const jar = new Jar();
  const page = await f(`${origin}${listPath}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
  jar.take(page);
  const html = await page.text();
  const layouts = html.match(/data-view-layouts=(?:'([^']+)'|"([^"]+)")/)?.slice(1).find(Boolean);
  if (!layouts) throw new Error("register page layout changed");
  const decoded = JSON.parse(Buffer.from(layouts.replace(/&quot;/g, '"'), "base64").toString("utf8")) as { Base64SecureConfiguration: string }[];
  const tokenRes = await f(`${origin}/_layout/tokenhtml`, { headers: { cookie: jar.header(), "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
  jar.take(tokenRes);
  const token = (await tokenRes.text()).match(/value="([^"]+)"/)?.[1];
  if (!token) throw new Error("no request token");
  const grid = await f(`${origin}/_services/entity-grid-data.json/7b138792-1090-45b6-9241-8f8d96d8c372`, {
    method: "POST",
    headers: { "content-type": "application/json", __RequestVerificationToken: token, "x-requested-with": "XMLHttpRequest", cookie: jar.header(), "user-agent": UA },
    body: JSON.stringify({ base64SecureConfiguration: decoded[0].Base64SecureConfiguration, sortExpression: "", search, page: 1, pageSize: 50, pagingCookie: "", filter: null, metaFilter: null, nlSearchFilter: null, timezoneOffset: -600, customParameters: [] }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!grid.ok) throw new Error(`register returned HTTP ${grid.status}`);
  const data = (await grid.json()) as { Records?: GridRecord[] };
  return data.Records ?? [];
}

export async function checkQld(q: { licenceNumber?: string; name?: string }, f: typeof fetch = fetch): Promise<LhResult> {
  const base = { source: "Queensland labour hire licence register", url: REGISTER_URL.QLD };
  const search = q.licenceNumber?.trim() || q.name?.trim();
  if (!search) return { ...base, status: "ERROR", message: "Add the licence number (or business name) to check." };
  try {
    const match = (recs: GridRecord[]) => {
      const rows = recs.map(qldRecordFields);
      return q.licenceNumber ? rows.find((r) => r.licenceNumber.toUpperCase() === q.licenceNumber!.toUpperCase()) ?? null : rows[0] ?? null;
    };
    // Suspended and cancelled first: a licence on those lists isn't current even if it's still on the register list.
    for (const [path, status] of [["/suspended-licence/", "SUSPENDED"], ["/cancelled-licence/", "CANCELLED"]] as const) {
      const r = match(await qldSearch(path, search, f));
      if (r) return { ...base, status, licenceNumber: r.licenceNumber, holder: r.holder, expiresAt: r.expires, registerStatus: status === "SUSPENDED" ? "Suspended" : "Cancelled", message: `${r.holder}: on the ${status.toLowerCase()} licences list. Using a ${status.toLowerCase()} provider is an offence in Queensland.` };
    }
    const r = match(await qldSearch("/licence-register/", search, f));
    if (!r) return { ...base, status: "NOT_FOUND", message: `No current licence found for "${search}".` };
    return {
      ...base, status: "ACTIVE", licenceNumber: r.licenceNumber, holder: r.holder, expiresAt: r.expires, conditions: r.conditions === "Yes" ? "Has conditions (see register)" : null,
      registerStatus: "On the register", message: `${r.holder}: on the register, so the licence is current (Queensland treats listed licences as current while renewals are processed).`,
    };
  } catch (e) {
    return { ...base, status: "ERROR", message: `The register couldn't be checked (${e instanceof Error ? e.message : "error"}). Check it on the register and record the result.` };
  }
}

export async function checkLabourHire(state: LhState, q: { licenceNumber?: string; abn?: string; name?: string }, f: typeof fetch = fetch): Promise<LhResult> {
  if (state === "VIC") return checkVic(q, f);
  if (state === "QLD") return checkQld(q, f);
  const name = state === "SA" ? "Consumer and Business Services public register" : "WorkSafe ACT labour hire register";
  return { status: "MANUAL_REQUIRED", source: name, url: REGISTER_URL[state], message: `${state} has no automated lookup. Open the register, search for the licence, and record what it shows.` };
}

// ---------------------------------------------------------------------------
// ABN Lookup
// ---------------------------------------------------------------------------

export interface AbnResult { ok: boolean; active: boolean; abn: string; entityName: string; status: string; gstRegistered: boolean; message: string }

/** ABN checksum (weights 10,1,3,5,7,9,11,13,15,17,19 after subtracting 1 from the first digit). */
export function validAbn(abn: string): boolean {
  const d = digits(abn);
  if (d.length !== 11) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const sum = d.split("").reduce((n, c, i) => n + (Number(c) - (i === 0 ? 1 : 0)) * w[i], 0);
  return sum % 89 === 0;
}

export function parseJsonp<T>(text: string): T {
  const m = text.trim().match(/^[\w$.]*\(([\s\S]*)\)\s*;?$/);
  return JSON.parse(m ? m[1] : text) as T;
}

export async function lookupAbn(abn: string, guid = process.env.ABR_GUID, f: typeof fetch = fetch): Promise<AbnResult> {
  const d = digits(abn);
  const none = { ok: false, active: false, abn: d, entityName: "", status: "", gstRegistered: false };
  if (!validAbn(d)) return { ...none, message: "That isn't a valid ABN (the check digits don't add up)." };
  if (!guid) return { ...none, message: "ABN Lookup isn't set up (ABR_GUID). The ABN passes its checksum but wasn't looked up." };
  const res = await f(`https://abr.business.gov.au/json/AbnDetails.aspx?abn=${d}&callback=cb&guid=${encodeURIComponent(guid)}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return { ...none, message: `ABN Lookup didn't answer (HTTP ${res.status}).` };
  const j = parseJsonp<{ Abn: string; AbnStatus: string; EntityName: string; Gst: string | null; Message: string }>(await res.text());
  if (j.Message) return { ...none, message: `ABN Lookup: ${j.Message}` };
  const active = j.AbnStatus === "Active";
  return { ok: true, active, abn: j.Abn || d, entityName: j.EntityName, status: j.AbnStatus, gstRegistered: Boolean(j.Gst), message: `${j.EntityName}: ABN ${j.AbnStatus.toLowerCase()}${j.Gst ? ", registered for GST" : ", not registered for GST"}.` };
}
