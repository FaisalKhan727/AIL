// Dated, approved versions of the pay rules (PayRuleSet). The first time a
// company's versions are read, its existing rules become an approved
// version effective from the beginning, so nothing changes until someone
// adds and approves a new one.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normaliseRules, type PayRules } from "@/lib/payroll";
import { versionOn, type RuleVersion } from "@/lib/payroll-versions";

export async function legacyRules(companyId: string): Promise<PayRules> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "pay_rules" } } });
  let parsed: unknown = {};
  try { parsed = row?.value ? JSON.parse(row.value) : {}; } catch { /* defaults */ }
  return normaliseRules(parsed);
}

export async function ruleVersions(companyId: string): Promise<RuleVersion<PayRules>[]> {
  let rows = await prisma.payRuleSet.findMany({ where: { companyId }, orderBy: { effectiveFrom: "desc" } });
  if (!rows.length) {
    const rules = await legacyRules(companyId);
    await prisma.payRuleSet.create({
      data: { companyId, name: "Rules in use before versioning", effectiveFrom: new Date("2000-01-01T00:00:00Z"), rules: rules as unknown as Prisma.InputJsonValue, status: "APPROVED", createdBy: "Vigilo", approvedBy: "Vigilo", approvedAt: new Date(), notes: "Created automatically from the pay rules you had set up." },
    });
    rows = await prisma.payRuleSet.findMany({ where: { companyId }, orderBy: { effectiveFrom: "desc" } });
  }
  return rows.map((r) => ({ id: r.id, effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10), status: r.status, rules: normaliseRules(r.rules) }));
}

/** Rules in force on a date (yyyy-MM-dd); today's by default. */
export async function rulesOn(companyId: string, date: string = new Date().toISOString().slice(0, 10)): Promise<PayRules> {
  const v = versionOn(await ruleVersions(companyId), date);
  return v ? v.rules : legacyRules(companyId);
}
