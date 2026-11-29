"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { standingUnit, UNIT_LABEL, type PayRules } from "@/lib/payroll";

/**
 * Checkboxes for the standing allowances (per hour, shift or week) set up in
 * the pay rules. Ticked ones are paid automatically on every shift.
 */
export function AllowancePicker({ value, onChange, idPrefix, hint }: { value: string[]; onChange: (v: string[]) => void; idPrefix: string; hint: string }) {
  const { data } = useQuery<{ rules: PayRules }>({ queryKey: ["pay-settings"], queryFn: () => api(`/api/payroll/settings`) });
  if (!data) return null;
  const list = data.rules.allowances.filter((a) => standingUnit(a.unit));
  const stale = value.filter((c) => !list.some((a) => a.code === c));
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">Allowances</legend>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {list.length === 0 ? (
        <p className="text-xs text-muted-foreground">No per-shift, per-hour or per-week allowances in the pay rules.</p>
      ) : (
        <div className="grid gap-1 sm:grid-cols-2">
          {list.map((a) => {
            const id = `${idPrefix}-${a.code}`;
            return (
              <label key={a.code} htmlFor={id} className="flex items-start gap-2 rounded-md border px-2 py-1.5 text-sm">
                <input
                  id={id}
                  type="checkbox"
                  className="mt-1"
                  checked={value.includes(a.code)}
                  onChange={(e) => onChange(e.target.checked ? [...value, a.code] : value.filter((c) => c !== a.code))}
                />
                <span>
                  {a.name}
                  <span className="num block text-xs text-muted-foreground">
                    {money(a.amount)} {UNIT_LABEL[a.unit]}
                    {a.weeklyCap ? `, up to ${money(a.weeklyCap)} a week` : ""}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      )}
      {stale.length > 0 && <p className="text-xs text-amber-700">Some allowances on this record are no longer in the pay rules and won&apos;t be paid.</p>}
    </fieldset>
  );
}
