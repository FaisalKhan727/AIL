// Which version of the pay rules applies on a date. Pure, for payroll and tests.

export interface RuleVersion<R> { id: string; effectiveFrom: string /* yyyy-MM-dd */; status: string; rules: R }

/** The approved version with the latest effective date on or before `date` (yyyy-MM-dd). */
export function versionOn<R>(versions: RuleVersion<R>[], date: string): RuleVersion<R> | null {
  let best: RuleVersion<R> | null = null;
  for (const v of versions) {
    if (v.status !== "APPROVED" || v.effectiveFrom > date) continue;
    if (!best || v.effectiveFrom > best.effectiveFrom) best = v;
  }
  return best;
}

/** Group items by the version in force on each item's date, keeping order. */
export function groupByVersion<R, T>(versions: RuleVersion<R>[], items: T[], dateOf: (t: T) => string) {
  const groups = new Map<string, { version: RuleVersion<R> | null; items: T[] }>();
  for (const it of items) {
    const v = versionOn(versions, dateOf(it));
    const k = v?.id ?? "none";
    const g = groups.get(k) ?? { version: v, items: [] };
    g.items.push(it);
    groups.set(k, g);
  }
  return Array.from(groups.values());
}
