// Optional modules a company can switch off in Settings. Security operations
// (alarm response, mobile patrols, vehicles) suit security companies; other
// workforces can hide them. Off means hidden in the UI and refused by the API.
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const MODULES = { security: "module_security" } as const;
export type ModuleKey = keyof typeof MODULES;

export async function moduleOn(companyId: string, m: ModuleKey): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: MODULES[m] } } });
  return row?.value !== "false"; // on unless switched off
}

/** A 404 response when the module is off, else null. */
export async function moduleOff(companyId: string, m: ModuleKey) {
  return (await moduleOn(companyId, m)) ? null : NextResponse.json({ error: "This feature is switched off for your company." }, { status: 404 });
}
