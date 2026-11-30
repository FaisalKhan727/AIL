// Official 2026 and 2027 public holidays for each state and territory, copied
// from the government page named in SOURCES (read 1 Dec 2026). Statewide
// holidays only: regional show days, local holidays (e.g. Brisbane's Royal
// Queensland Show, Tasmanian regional days), bank holidays and public-service
// only days are left out; add them per location if they apply. Part-day
// holidays carry the local time they start ("from").
import type { AuState } from "@/lib/payroll";

export interface HolidayDef { date: string; name: string; from?: string }

export const SOURCES: Record<AuState, string> = {
  VIC: "https://business.vic.gov.au/business-information/public-holidays",
  NSW: "https://www.nsw.gov.au/about-nsw/public-holidays",
  QLD: "https://www.qld.gov.au/recreation/travel/holidays/public",
  SA: "https://www.safework.sa.gov.au/resources/public-holidays",
  WA: "https://www.wa.gov.au/service/employment/workplace-arrangements/public-holidays-western-australia",
  TAS: "https://worksafe.tas.gov.au/topics/laws-and-compliance/public-holidays",
  ACT: "https://www.act.gov.au/living-in-the-act/public-holidays-school-terms-and-daylight-saving",
  NT: "https://nt.gov.au/nt-public-holidays",
};

/** Notes shown next to the preset, for what's deliberately not included. */
export const NOTES: Partial<Record<AuState, string>> = {
  VIC: "The 2027 Friday before the AFL Grand Final isn't announced yet.",
  NSW: "The August Bank Holiday isn't a declared public holiday, so it's left out.",
  QLD: "The Royal Queensland Show day (Brisbane area) and other show days are regional; add them to the locations they apply to.",
  TAS: "Regional days (Royal Hobart Regatta, Recreation Day, show days) and Easter Tuesday (public service only) are left out.",
  NT: "Regional show days are left out; add the one for each location's region.",
};

const L = (s: string): HolidayDef[] => s.trim().split("\n").map((line) => {
  const [date, name, from] = line.split("|").map((x) => x.trim());
  return { date, name, ...(from ? { from } : {}) };
});

export const AU_HOLIDAYS: Record<AuState, HolidayDef[]> = {
  VIC: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-03-09|Labour Day
2026-04-03|Good Friday
2026-04-04|Easter Saturday
2026-04-05|Easter Sunday
2026-04-06|Easter Monday
2026-04-25|ANZAC Day
2026-06-08|King's Birthday
2026-09-25|Friday before the AFL Grand Final
2026-11-03|Melbourne Cup
2026-12-25|Christmas Day
2026-12-26|Boxing Day
2026-12-28|Boxing Day (additional day)
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-08|Labour Day
2027-03-26|Good Friday
2027-03-27|Easter Saturday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-25|ANZAC Day
2027-06-14|King's Birthday
2027-11-02|Melbourne Cup
2027-12-25|Christmas Day
2027-12-27|Christmas Day (additional day)
2027-12-26|Boxing Day
2027-12-28|Boxing Day (additional day)`),
  NSW: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-04-03|Good Friday
2026-04-04|Easter Saturday
2026-04-05|Easter Sunday
2026-04-06|Easter Monday
2026-04-25|Anzac Day
2026-04-27|Anzac Day (additional day)
2026-06-08|King's Birthday
2026-10-05|Labour Day
2026-12-25|Christmas Day
2026-12-26|Boxing Day
2026-12-28|Boxing Day (additional day)
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-26|Good Friday
2027-03-27|Easter Saturday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-25|Anzac Day
2027-04-26|Anzac Day (additional day)
2027-06-14|King's Birthday
2027-10-04|Labour Day
2027-12-25|Christmas Day
2027-12-27|Christmas Day (additional day)
2027-12-26|Boxing Day
2027-12-28|Boxing Day (additional day)`),
  QLD: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-04-03|Good Friday
2026-04-04|The day after Good Friday
2026-04-05|Easter Sunday
2026-04-06|Easter Monday
2026-04-25|Anzac Day
2026-05-04|Labour Day
2026-10-05|King's Birthday
2026-12-24|Christmas Eve (6pm to midnight)|18:00
2026-12-25|Christmas Day
2026-12-26|Boxing Day
2026-12-28|Boxing Day (additional day)
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-26|Good Friday
2027-03-27|The day after Good Friday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-26|Anzac Day (observed)
2027-05-03|Labour Day
2027-10-04|King's Birthday
2027-12-24|Christmas Eve (6pm to midnight)|18:00
2027-12-25|Christmas Day
2027-12-27|Christmas Day (additional day)
2027-12-26|Boxing Day
2027-12-28|Boxing Day (additional day)`),
  SA: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-03-09|Adelaide Cup Day
2026-04-03|Good Friday
2026-04-04|Easter Saturday
2026-04-05|Easter Sunday
2026-04-06|Easter Monday
2026-04-25|ANZAC Day
2026-06-08|King's Birthday
2026-10-05|Labour Day
2026-12-24|Christmas Eve (7pm to midnight)|19:00
2026-12-25|Christmas Day
2026-12-26|Proclamation Day holiday
2026-12-28|Proclamation Day (additional day)
2026-12-31|New Year's Eve (7pm to midnight)|19:00
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-08|Adelaide Cup Day
2027-03-26|Good Friday
2027-03-27|Easter Saturday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-25|ANZAC Day
2027-06-14|King's Birthday
2027-10-04|Labour Day
2027-12-24|Christmas Eve (7pm to midnight)|19:00
2027-12-25|Christmas Day
2027-12-26|Proclamation Day holiday and Boxing Day
2027-12-27|Christmas Day (additional day)
2027-12-28|Proclamation Day (additional day)
2027-12-31|New Year's Eve (7pm to midnight)|19:00`),
  WA: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-03-02|Labour Day
2026-04-03|Good Friday
2026-04-05|Easter Sunday
2026-04-06|Easter Monday
2026-04-25|Anzac Day
2026-04-27|Anzac Day (additional day)
2026-06-01|Western Australia Day
2026-09-28|King's Birthday
2026-12-25|Christmas Day
2026-12-26|Boxing Day
2026-12-28|Boxing Day (additional day)
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-01|Labour Day
2027-03-26|Good Friday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-25|Anzac Day
2027-04-26|Anzac Day (additional day)
2027-06-07|Western Australia Day
2027-09-27|King's Birthday
2027-12-25|Christmas Day
2027-12-27|Christmas Day (additional day)
2027-12-26|Boxing Day
2027-12-28|Boxing Day (additional day)`),
  TAS: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-03-09|Eight Hours Day
2026-04-03|Good Friday
2026-04-06|Easter Monday
2026-04-25|ANZAC Day
2026-06-08|King's Birthday
2026-12-25|Christmas Day
2026-12-28|Boxing Day (observed)
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-08|Eight Hours Day
2027-03-26|Good Friday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-25|ANZAC Day
2027-06-14|King's Birthday
2027-12-25|Christmas Day
2027-12-27|Christmas Day (additional day)
2027-12-28|Boxing Day (observed)`),
  ACT: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-03-09|Canberra Day
2026-04-03|Good Friday
2026-04-04|Easter Saturday
2026-04-05|Easter Sunday
2026-04-06|Easter Monday
2026-04-25|ANZAC Day
2026-04-27|ANZAC Day (additional day)
2026-06-01|Reconciliation Day
2026-06-08|King's Birthday
2026-10-05|Labour Day
2026-12-25|Christmas Day
2026-12-26|Boxing Day
2026-12-28|Boxing Day (additional day)
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-08|Canberra Day
2027-03-26|Good Friday
2027-03-27|Easter Saturday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-25|ANZAC Day
2027-04-26|ANZAC Day (additional day)
2027-05-31|Reconciliation Day
2027-06-14|King's Birthday
2027-10-04|Labour Day
2027-12-25|Christmas Day
2027-12-27|Christmas Day (additional day)
2027-12-26|Boxing Day
2027-12-28|Boxing Day (additional day)`),
  NT: L(`
2026-01-01|New Year's Day
2026-01-26|Australia Day
2026-04-03|Good Friday
2026-04-04|Easter Saturday
2026-04-05|Easter Sunday
2026-04-06|Easter Monday
2026-04-25|Anzac Day
2026-05-04|May Day
2026-06-08|King's Birthday
2026-08-03|Picnic Day
2026-12-24|Christmas Eve (7pm to midnight)|19:00
2026-12-25|Christmas Day
2026-12-26|Boxing Day
2026-12-28|Boxing Day Monday
2026-12-31|New Year's Eve (7pm to midnight)|19:00
2027-01-01|New Year's Day
2027-01-26|Australia Day
2027-03-26|Good Friday
2027-03-27|Easter Saturday
2027-03-28|Easter Sunday
2027-03-29|Easter Monday
2027-04-26|Anzac Day
2027-05-03|May Day
2027-06-14|King's Birthday
2027-08-02|Picnic Day
2027-12-24|Christmas Eve (7pm to midnight)|19:00
2027-12-25|Christmas Day
2027-12-27|Christmas Day (additional day)
2027-12-26|Boxing Day
2027-12-28|Boxing Day (additional day)
2027-12-31|New Year's Eve (7pm to midnight)|19:00`),
};
