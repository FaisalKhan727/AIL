// Parsing and formatting for the time picker. Values are "HH:mm" (24-hour),
// the same as <input type="time">, so callers and APIs don't change.

/**
 * Read what people actually type: "10p", "10pm", "10:30 pm", "1030p", "7.30am",
 * "2230", "22", "9", "noon", "midnight". Without am/pm, 0–23 is 24-hour time.
 * Returns "HH:mm" or null when it isn't a time.
 */
export function parseTime(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  if (s === "noon" || s === "midday") return "12:00";
  if (s === "midnight") return "00:00";
  const m = /^(\d{1,4})(?:[:.h](\d{1,2}))?(a|am|p|pm)?$/.exec(s);
  if (!m) return null;
  let [, hs, ms, ap] = m;
  if (ms === undefined && hs.length > 2) { ms = hs.slice(-2); hs = hs.slice(0, -2); }
  if (ms !== undefined && ms.length !== 2) return null;
  let h = Number(hs);
  const min = ms === undefined ? 0 : Number(ms);
  if (!Number.isInteger(h) || !Number.isInteger(min) || min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap.startsWith("a")) h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export const toMins = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
export const fromMins = (n: number) => { const x = ((n % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };

/** "22:00" -> "10:00 pm" */
export function to12h(v: string): string {
  const h = Number(v.slice(0, 2));
  const m = v.slice(3, 5);
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "am" : "pm"}`;
}

/** Length from `from` to `to`, wrapping past midnight: "22:00" -> "02:00" is 4 h. */
export function spanMins(from: string, to: string): number {
  const d = toMins(to) - toMins(from);
  return d <= 0 ? d + 1440 : d;
}

/** "4 h", "30 min", "4 h 30 min" */
export function fmtSpan(mins: number): string {
  const h = Math.floor(mins / 60), m = mins % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * Choices for the list: every `step` minutes. With `after`, the list starts
 * just after that time and runs for 24 hours (for "finish" fields).
 */
export function timeOptions(step = 15, after?: string | null): string[] {
  const out: string[] = [];
  if (after) {
    const a = toMins(after);
    for (let d = step; d <= 1440; d += step) out.push(fromMins(a + d));
  } else {
    for (let t = 0; t < 1440; t += step) out.push(fromMins(t));
  }
  return out;
}

/** The option nearest to a value (for highlighting while typing). */
export function nearestIndex(options: string[], v: string): number {
  if (!options.length) return -1;
  const t = toMins(v);
  let best = 0, bestD = Infinity;
  options.forEach((o, i) => { const d = Math.min(Math.abs(toMins(o) - t), 1440 - Math.abs(toMins(o) - t)); if (d < bestD) { bestD = d; best = i; } });
  return best;
}
